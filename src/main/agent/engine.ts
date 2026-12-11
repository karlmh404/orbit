import { readPublicSources } from './deep-research'
import { publicSourceURL } from './deep-research/network'
import { readerObservation } from './deep-research/evidence'
import {
  parseProcedureTask,
  runProcedureTask,
  isProcedureDestination,
  type ProcedureTask,
} from './skills/procedure-task'
import type {
  ProceduralStore,
} from './skills/procedural'
import { compileRecipe } from './skills/recipes'
import { randomUUID } from 'node:crypto'
import { identifyCVControl } from '../../shared/application-attachment'
import { authorizeApplicationField } from './application-permissions'
import {
  formFields, formLabels, parseFormObjective,
  matchApprovedFields, sameFormOrigin,
  type NativeFormTask,
} from '../../shared/application-form'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentReply, AgentRun, RunStatus } from '../../shared/agent'
import { terminalRun } from '../../shared/agent'
import type { ModelProvider } from '../model-provider'
import { modelContext, sanitizeObservation, verifyEvidence } from './context'
import type { FormReceipt, ObservationRecord } from './context'
import { abortable } from './abort'
import { append, transition } from './events'
import type { RunStore } from './history'
import { authorize, createScope } from './permissions'
import { requestDecision } from './model-turn'
import type { Decision, StartInput } from './protocol'
import {
  runBrowseBatch,
  type BrowseBatch,
} from './browse-batch'
import {
  compileWorkflow,
  matchesWorkflowControl,
  type WorkflowDecision,
} from './workflow'
import { clean, sourceURL } from './redact'
import type { AgentEnvironment, AgentTool, ToolResult } from './registry'
import { isSearchResults, recordFindings, researchContext, researchURL } from './research'
import type { ResearchState } from './research'
import { rankSearchCandidates } from './research-candidates'
import { searchThenVisitRanked } from './research-flow'
import type { PagePolicy } from '../browser/cdp'

const failReasons = {
  unavailable: 'The browser task is unavailable in the current environment.',
  insufficient_evidence: 'The task could not be verified from the available page evidence.',
  out_of_scope: 'The objective needs an operation outside the current browser scope.',
}
const pauseReasons = {
  authentication: 'Complete website sign-in manually, then resume.',
  captcha: 'Complete the website challenge manually, then resume.',
  missing_information: 'The task needs information that was not provided. Complete that step manually or start a new task with the missing detail.',
  website_restriction: 'The website needs manual interaction. Review the browser before resuming.',
}
export class EndRun extends Error {}
export class PauseRun extends Error {}

type scopeFactory = ReturnType<typeof createScope>
interface Dependencies {
  readPublicSources?: typeof readPublicSources
  procedures?: () => ProceduralStore
  provider: Pick<ModelProvider, 'stream'>
  environment(scope: scopeFactory): AgentEnvironment
  store: RunStore
  memoryContext?: (objective: string) =>
    import('../memory/retrieval').TaskMemoryContext | undefined
  available(model: string): boolean
  publish(run: AgentRun): void
}

interface Session {
  procedureTask?: ProcedureTask
  procedureStarted?: boolean
  scheduledResearch?: boolean
  formTask?: NativeFormTask
  formOpened?: boolean
  attachmentAttempted?: boolean
  attachmentVerified?: boolean
  run: AgentRun
  scope: scopeFactory
  env: AgentEnvironment
  deadline: AbortController
  timer: NodeJS.Timeout
  segment?: AbortController
  intent?: 'pause' | 'stop'
  approval?: (answer: boolean) => void
  initialized: boolean
  stopReason?: string
  records: ObservationRecord[]
  receipts: FormReceipt[]
  research?: ResearchState
  sourcePage?: ObservationRecord
  failures: number
  last: string
  used: Set<string>
  repeated: Map<string, number>
  version: number
  lastMutation?: { url: string; baseline: string }
  replans: number
}

function fingerprint(record?: ObservationRecord) {
  const page = record?.page
  return page ? JSON.stringify([page.url, page.title, page.text, page.position,
    page.scrollRegions?.map(
      ({ x, y, maxX, maxY }) => [x, y, maxX, maxY]
    ),
    page.elements.map(({ label, role, disabled, interaction }) => [label, role, disabled, interaction])]) : ''
}

function requiredExcerpts(objective: string) {
  // Explicit text following "verify" is useful as a deterministic additional
  // check. Other objectives use model-proposed criteria plus literal evidence.
  return [...objective.matchAll(/\bverify(?:\s+(?:the|actual|that|success|page|message|text|expected|shows|says))*\s*[:=]?\s*["“]([^"”]{8,440})["”]/gi)]
    .slice(0, 5).map((match) => clean(match[1], 440))
}

export function createAgent(deps: Dependencies) {
  let current: Session | undefined
  let disposed = false

  function emit(session: Session) {
    deps.store.save(session.run)
    deps.publish(structuredClone(session.run))
  }
  function log(session: Session, kind: Parameters<typeof append>[1]['kind'], message: string, tool?: string, code?: string) {
    append(session.run, { kind, message, tool, code })
    emit(session)
  }
  function phase(session: Session, status: RunStatus, message?: string) {
    transition(session.run, status)
    if (message) log(session, 'state', message)
    else emit(session)
  }

  function finish(session: Session, status: 'completed' | 'failed' | 'cancelled', result: string) {
    if (terminalRun(session.run.status)) return
    clearTimeout(session.timer)
    session.env.lock(false)
    session.approval = undefined
    session.run.approval = undefined
    session.run.current = undefined
    session.run.pausedReason = undefined
    session.run.endedAt = Date.now()
    session.run.durationMs = session.run.endedAt - session.run.startedAt
    session.run.result = result
    const partial = status === 'failed' && (
      (session.research && session.run.evidence.length > 0) ||
      (session.formTask && session.run.verified > 0)
    )
    if (partial) session.run.result = `Verified partial results for ${session.run.verified} of ${session.run.criteria.length} criteria. ${result}`
    session.formTask = undefined
    phase(session, partial ? 'partial' : status, session.run.result)
  }

  async function toolCall(session: Session, tool: AgentTool, args: Record<string, unknown>, signal: AbortSignal, policy?: PagePolicy): Promise<ToolResult> {
    signal.throwIfAborted()
    const { run } = session
    if (run.actions >= run.budgets.actions) throw new EndRun('The browser action budget was exhausted before completion could be verified.')
    const observation = tool.name === 'browser.observe'
    run.actions++
    run.current = tool.name === 'browser.observe' ? 'Reading the current page' : tool.description
    phase(session, observation ? 'observing' : 'running')
    log(session, 'tool', observation ? 'Read the current browser page.' : tool.description, tool.name)
    const timeout = AbortSignal.timeout(tool.timeoutMs)
    const toolSignal = AbortSignal.any([signal, timeout])
    let result: ToolResult
    try {
      result = await abortable(toolSignal, () => tool.execute(args, toolSignal, policy))
      if (timeout.aborted) result = { ok: false, code: 'timeout', message: 'The browser operation timed out.' }
    } catch (error) {
      if (signal.aborted) throw error
      result = timeout.aborted ? { ok: false, code: 'timeout', message: 'The browser operation timed out.' } :
        { ok: false, code: 'browser_error', message: 'The browser could not complete the operation.' }
    }
    signal.throwIfAborted()
    if (!session.research && session.env.loginRequired()) throw new PauseRun(pauseReasons.authentication)
    if (result.ok) {
      if (!observation) session.last = clean(result.summary, 500)
      if (result.observation) {
        if (!session.research && result.observation.intervention) throw new PauseRun(pauseReasons[result.observation.intervention])
        const page = sanitizeObservation(result.observation)
        const id = (session.records.at(-1)?.id ?? 0) + 1
        session.records.push({ id, page, version: session.version, pageKey: session.research ? researchURL(session.env.url()) : undefined, readAt: Date.now(),
          focus: observation && typeof args.focus === 'string'
            ? args.focus : undefined })
        if (session.records.length > 10) session.records.shift()
        log(session, 'observation', `Observation ${id} · ${page.title || sourceURL(page.url)} · ${page.elements.length} controls.`, tool.name)
      } else {
        log(session, 'tool', session.last, tool.name)
      }
    }
    return result
  }

  async function acceptObservation(session: Session, record: ObservationRecord, signal: AbortSignal, searchPage = false) {
    const research = session.research
    if (!research) return record
    const key = record.pageKey ?? ''
    if (key && (searchPage || isSearchResults(key))) research.searchPages.add(key)
    const rejectRef = record.page.obstacle?.rejectRef
    const origin = sourceURL(key)
    const click = session.env.registry.get('browser.click')
    if (origin && rejectRef && click && !record.page.intervention && !research.cookies.has(origin) &&
        (research.searchPages.has(key) || research.reviewed.has(key)) &&
        session.run.actions + 2 <= session.run.budgets.actions) {
      research.cookies.add(origin)
      const rejected = await toolCall(session, click, { ref: rejectRef }, signal, 'cookie_reject')
      if (rejected.ok) return observe(session, signal)
    }
    if (key) research.visits.set(key, research.visits.get(key) === 'irrelevant' ? 'irrelevant' :
      record.page.obstacle || record.page.intervention ? 'blocked' : 'read')
    if (research.searchPages.has(key)) research.searchResults.add(record.id)
    return record
  }

  async function observe(
    session: Session, signal: AbortSignal,
    searchPage = false, focus?: string,
  ): Promise<ObservationRecord | undefined> {
    if (!session.research && session.env.loginRequired()) throw new PauseRun(pauseReasons.authentication)
    if (!session.env.url()) return
    const tool = session.env.registry.get('browser.observe')
    if (!tool) throw new EndRun('The browser observation tool is unavailable.')
    const result = await toolCall(
      session, tool, focus ? { focus } : {}, signal, 'observe'
    )
    if (result.ok && result.observation) {
      const record = session.records.at(-1)!
      session.sourcePage = record
      return acceptObservation(session, record, signal, searchPage)
    }
    if (!result.ok) {
      session.sourcePage = undefined
      session.last = result.message
      log(session, 'error', clean(result.message, 240), tool.name, result.code)
    }
  }

  async function recover(session: Session, signal: AbortSignal, code: string, message: string, refresh = true, tool?: string) {
    session.failures++
    session.run.failures++
    session.last = message
    phase(session, 'recovering')
    log(session, 'error', message, tool, code)
    if (session.failures > session.run.budgets.recoveries) {
      throw new EndRun(`Recovery was exhausted. ${message}`)
    }
    session.run.recoveries++
    if (refresh) {
      if (session.env.url()) await observe(session, signal)
      else log(session, 'observation', 'The browser has no loaded page.')
    }
    session.last = message
  }

  function deepResearchEnabled(session: Session) {
    return !!session.research &&
      !session.scheduledResearch &&
      /^\[deep-research\](?:\s|$)/.test(
        session.run.objective
      ) &&
      !/\[memory(?::|\])/i.test(
        session.run.objective
      )
  }

  async function readResearchBatch(
    session: Session,
    input: string[],
    signal: AbortSignal,
  ): Promise<number> {
    signal.throwIfAborted()

    const research = session.research

    if (!research) return 0

    const urls = [...new Set(input)].slice(0, 3)

    const remaining = () =>
      session.run.budgets.actions -
      session.run.actions

    const attempted = new Set<string>()
    const handled = new Set<string>()

    if (deepResearchEnabled(session)) {
      const eligible: string[] = []

      // Reserve two browser actions per attempted
      // static read, in case fallback is necessary.
      const limit = Math.min(
        3, Math.floor(remaining() / 3)
      )

      for (const raw of urls) {
        if (eligible.length >= limit) break

        if (
          research.visits.has(raw) ||
          isSearchResults(raw)
        ) continue

        let url: URL

        try {
          url = new URL(raw)
        } catch {
          continue
        }

        // Reuse trusted task scope before permitting
        // any direct network request.
        if (
          !session.scope.allowsNavigation(url) ||
          !session.scope.network.allowsRequest(
            url, 'GET', true,
          )
        ) {
          handled.add(raw)
          continue
        }

        if (!publicSourceURL(
          raw, [url.hostname]
        )) continue

        eligible.push(raw)
      }

      if (eligible.length) {
        const hosts = [...new Set(
          eligible.map(raw => new URL(raw).hostname)
        )]

        // Count every requested source against the
        // original action budget, including failures.
        session.run.actions += eligible.length

        for (const raw of eligible) {
          attempted.add(raw)
        }

        session.run.current =
          'Reading public sources concurrently'

        phase(session, 'observing')

        log(
          session, 'state',
          'Lightweight reader retrieving ' +
            eligible.length + ' public source(s).',
        )

        const reader =
          deps.readPublicSources ?? readPublicSources

        let results: Awaited<
          ReturnType<typeof readPublicSources>
        > = []

        try {
          results = await reader({
            urls: eligible,
            allowedHosts: hosts,
            query: session.run.objective + ' ' +
              ([...research.searches].at(-1) ?? ''),
            signal,
          })
        } catch {
          signal.throwIfAborted()
          // Unavailable reader: continue through
          // the normal authorized browser path.
        }

        signal.throwIfAborted()

        for (const raw of eligible) {
          const result = results.find(
            item => item.url === raw
          )

          if (!result) continue

          if (result.status === 'duplicate') {
            research.visits.set(raw, 'irrelevant')
            handled.add(raw)
            continue
          }

          if (result.status !== 'read') continue

          if (result.document.url !== raw) continue

          const id =
            (session.records.at(-1)?.id ?? 0) + 1

          const record = readerObservation(
            result.document, id,
          )

          if (!record) continue

          session.records.push(record)

          if (session.records.length > 10) {
            session.records.shift()
          }

          // Preserve sourcePage: the lightweight
          // reader did not navigate Chromium.
          research.visits.set(raw, 'read')

          handled.add(raw)

          log(
            session,
            'observation',
            'Reader observation ' + id +
              ' · ' + record.page.title,
          )
        }

        session.last =
          'Public reader finished. Review extracted ' +
          'source evidence and browser fallbacks.'
      }
    }

    // Existing browser path, including every
    // normal navigation and permission check.
    for (const url of urls) {
      signal.throwIfAborted()

      if (
        handled.has(url) ||
        research.visits.has(url)
      ) continue

      if (remaining() < 2) break

      attempted.add(url)

      await action(session, {
        kind: 'action',
        tool: 'browser.navigate',
        args: { url },
      }, signal)
    }

    return attempted.size
  }

  function rankedSourceURLs(session: Session): string[] {
    const research = session.research
    const record = session.sourcePage

    if (
      !research ||
      !record ||
      !research.searchResults.has(record.id) ||
      record.version !== session.version ||
      record.pageKey !== researchURL(session.env.url()) ||
      record.page.obstacle ||
      record.page.intervention ||
      session.run.actions + 2 > session.run.budgets.actions
    ) return []

    const latestQuery = [...research.searches].at(-1) ?? ''
    const query = session.run.objective + ' ' + latestQuery

    return [...new Set(rankSearchCandidates(
      query,
      session.env.url(),
      record.page.elements,
      [...research.visits.keys()],
      12,
    ).map(researchURL).filter(Boolean))]
      .filter(url =>
        !research.visits.has(url) &&
        !isSearchResults(url)
      )
      .slice(0, 3)
  }

  async function nextDecision(session: Session, signal: AbortSignal) {
    const { run } = session
    if (run.modelRequests >= Math.min(160, run.budgets.actions * 3 + 6)) {
      throw new EndRun('The model request budget was exhausted before verification.')
    }
    phase(session, 'planning')
    run.current = 'Planning next action'
    run.modelRequests++
    emit(session)
    const context = modelContext(run, session.env.registry, session.records, session.last, !run.criteria.length, session.receipts, session.research && {
      ...researchContext(run, session.research),
      rankedCandidateCount: rankedSourceURLs(session).length,
    }, deps.memoryContext?.(run.objective))
    run.contextSize = context.reduce((size, message) => size + message.content.length, 0)
    const turn = await requestDecision(deps.provider, run.model, context, signal)
    run.providerAttempts = (run.providerAttempts ?? 0) + (turn.providerAttempts ?? 1)
    if (turn.kind === 'decision') {
      if (turn.corrected) log(session, 'error', 'The first model response was malformed; a bounded correction succeeded.', undefined, 'invalid_model_response')
      return turn.decision
    }
    if (turn.kind === 'invalid') {
      await recover(session, signal, 'invalid_model_response',
        'The selected model returned invalid structured output. Orbit stopped observation refresh for this provider-only recovery.', false)
      return null
    }
    const diagnostic = turn.diagnostic
    if (diagnostic) {
      const details = [
        diagnostic.provider ?? 'unknown provider',
        diagnostic.model ?? run.model,
        diagnostic.status ? `HTTP ${diagnostic.status}` : 'no HTTP status',
        `code=${diagnostic.code ?? 'provider_error'}`,
        `${diagnostic.durationMs}ms`,
        diagnostic.cooldownRemainingMs !== undefined ? `cooldown=${diagnostic.cooldownRemainingMs}ms` : 'cooldown=none',
        `fallback=${diagnostic.attemptedFallback ? 'attempted' : 'none'}`,
        `context=${diagnostic.contextSize} chars`,
      ].join(' | ')
      log(session, 'error', `Provider request failed: ${details}`,
        undefined, diagnostic.code ?? 'provider_error')
    }
    if (turn.kind === 'authentication' || !deps.available(run.model)) {
      throw new PauseRun('Reconnect or configure the selected model provider in Settings, then resume.')
    }
    if (turn.kind === 'usage_limit') {
      throw new PauseRun('The selected provider reported a usage limit. Resume when capacity is restored.')
    }
    if (turn.kind === 'cooldown') {
      const remaining = diagnostic?.cooldownRemainingMs
      throw new PauseRun(remaining
        ? `Free providers are cooling down for about ${Math.ceil(remaining / 1000)} seconds. Orbit stopped rapid retries; resume later.`
        : 'Free providers are temporarily unavailable. Orbit stopped rapid retries; resume later.')
    }
    await recover(session, signal,
      turn.kind === 'context_limit' ? 'context_limit' :
        turn.kind === 'rate_limit' ? 'rate_limit' : 'model_request',
      turn.kind === 'context_limit'
        ? 'The provider context limit was reached. Reduced context recovery is required.'
        : 'The selected provider could not provide the next step. Review provider status; Orbit did not re-observe the unchanged page.',
      false)
    return null
  }

  async function requestApproval(session: Session, risk: 'submission' | 'irreversible', detail: string, origin: string, signal: AbortSignal) {
    const id = randomUUID()
    const answer = new Promise<boolean>((resolve, reject) => {
      const abort = () => { session.approval = undefined; reject(signal.reason) }
      session.approval = (allowed) => { signal.removeEventListener('abort', abort); resolve(allowed) }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
    session.run.approval = { id, risk, detail, origin }
    phase(session, 'awaiting_approval')
    log(session, 'approval', 'Waiting for approval of a possible external submission.')
    try { return await answer }
    finally { session.approval = undefined; session.run.approval = undefined }
  }

  async function action(session: Session, decision: Extract<Decision, { kind: 'action' }>, signal: AbortSignal): Promise<boolean | void> {
    if (
      session.scheduledResearch &&
      ![
        'browser.navigate',
        'browser.search',
        'browser.observe',
        'browser.scroll',
      ].includes(decision.tool)
    ) {
      throw new EndRun(
        'Scheduled research cannot interact with application controls.'
      )
    }

    const tool = session.env.registry.get(decision.tool)
    const parsed = tool?.schema.safeParse(decision.args)
    if (!tool || !parsed?.success) return recover(session, signal, 'invalid_arguments', 'The model selected an unknown tool or supplied invalid arguments.')
    const args = parsed.data as Record<string, unknown>
    const before = session.research
      ? session.sourcePage
      : session.records.at(-1)

    const element = before?.page.elements.find(({ ref }) => ref === args.ref)
    const url = session.env.url()
    const research = session.research
    const navigation = tool.name === 'browser.navigate' || tool.name === 'browser.search'
    if (research) {
      const current = session.sourcePage
      const activeURL = researchURL(url)
      if (tool.name === 'browser.observe' && !args.focus && !current?.focus && current?.pageKey === activeURL && current.version === session.version &&
          !current.page.obstacle && !current.page.intervention && Date.now() - (current.readAt ?? 0) < 5000) {
        session.last = `Observation ${current.id} is still recent. Review its evidence or move to an unread source.`
        return
      }
      const searchPage = current && research.searchResults.has(current.id)
      if (tool.name === 'browser.click' && searchPage && args.ref &&
          current.page.elements.some(({ ref, interaction }) => ref === args.ref && interaction === 'link')) {
        const target = current.page.elements.find(({ ref }) => ref === args.ref)?.destination
        const direct = target && researchURL(target)
        if (direct && new URL(direct).origin !== sourceURL(url)) {
          return action(session, { kind: 'action', tool: 'browser.navigate', args: { url: direct } }, signal)
        }
      }
      if (!navigation && !['browser.observe', 'browser.scroll'].includes(tool.name)) {
        return recover(session, signal, 'research_read_only', 'Research uses searches, direct sources, reads and scrolling. Leave this control alone.', false, tool.name)
      }
      if (tool.name === 'browser.scroll' && (!current || research.visits.get(activeURL) === 'blocked' ||
          research.visits.get(activeURL) === 'irrelevant' || (!searchPage && !research.reviewed.has(current.pageKey ?? '')))) {
        return recover(session, signal, 'review_source', 'Review page relevance before interacting, or move to another source.', false, tool.name)
      }
      if (navigation && session.run.actions + 2 > session.run.budgets.actions) {
        throw new EndRun('The remaining action budget cannot load and verify another source.')
      }
      if (tool.name === 'browser.search') {
        const query = String(args.query).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
        if (research.searches.has(query)) return recover(session, signal, 'duplicate_search', 'That query was attempted. Change the terms or visit a direct source.', false, tool.name)
        research.searches.add(query)
      }
      if (tool.name === 'browser.navigate') {
        const requested = researchURL(String(args.url))
        if (research.visits.has(requested)) {
          return recover(session, signal, 'visited_source', 'That source was already attempted. Choose an unread source.', false, tool.name)
        }
        if (requested) research.visits.set(requested, 'read')
      }
    }
    const form = session.formTask

    if (form) {
      if (tool.name === 'browser.navigate') {
        if (args.url !== form.url) {
          throw new EndRun('Navigation was not approved for this form.')
        }
      } else {
        const match = before && matchApprovedFields(
          form.values, before.page.elements,
        ).find(item =>
          item.ref === args.ref &&
          item.operation === tool.name &&
          Object.entries(args).some(([key, value]) =>
            key !== 'ref' && value === item.value
          )
        )

        if (
          !match ||
          before?.version !== session.version ||
          before.page.obstacle ||
          before.page.intervention ||
          !sameFormOrigin(url, form.url)
        ) {
          throw new EndRun('The form control or destination was not approved.')
        }
      }
    }

    const permission =
      form && tool.name !== 'browser.navigate'
        ? authorizeApplicationField({
            task: form,
            tool: tool.name,
            args,
            element: before?.version === session.version
              ? element
              : undefined,
            url,
          })
        : authorize({
            tool: tool.name,
            args,
            risk: tool.risk,
            objective: session.run.objective,
            element: before?.version === session.version
              ? element
              : undefined,
            url,
            local: session.scope.explicitlyLocal(url),
          })

    if (permission.kind === 'pause') throw new PauseRun(permission.message)
    if (permission.kind === 'deny') return recover(session, signal, 'permission_denied', permission.message)

    const signature = JSON.stringify([tool.name, Object.entries(args).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) =>
      key === 'ref' && element ? [key, element.label, element.role] : [key, value]),
      fingerprint(before)])
    const formPreparation = tool.name === 'browser.type' || tool.name === 'browser.select'
    const read = tool.name === 'browser.observe' || tool.name === 'browser.list_tabs'
    // Keep the pre-dispatch guard for mutations without a browser-side no-op
    // check. Reads and form preparation are evaluated using their live result.
    if (!read && !formPreparation) {
      const repeats = (session.repeated.get(signature) ?? 0) + 1
      session.repeated.set(signature, repeats)
      if (repeats >= 3) return recover(session, signal, 'repeated_action',
        'The same browser action is recurring without progress.', true, tool.name)
    }

    if (permission.kind === 'review') {
      if (session.formTask) {
        throw new EndRun(
          'Native form preparation cannot perform an external submission.'
        )
      }
      const identity = JSON.stringify([tool.name, sourceURL(url), element?.label, element?.role])
      if (session.used.has(identity)) {
        return recover(session, signal, 'submission_already_attempted', 'This action was already approved and attempted. Orbit will not repeat it.')
      }
      if (session.run.actions + 2 >= session.run.budgets.actions) {
        throw new EndRun('Too few browser actions remain to review, execute and verify a submission.')
      }
      const accepted = await requestApproval(session, 'submission', permission.message, sourceURL(url), signal)
      log(session, 'approval', accepted ? 'User approved this one interaction.' : 'User declined the interaction.')
      if (!accepted) return recover(session, signal, 'approval_denied', 'The user declined the external action.')
      const refreshed = await observe(session, signal, false, before?.focus)
      const same = refreshed?.page.elements.find(({ ref }) => ref === args.ref)
      if (!same || same.disabled || same.interaction !== element?.interaction || same.label !== element?.label ||
          session.env.url() !== url || fingerprint(refreshed) !== fingerprint(before)) {
        return recover(session, signal, 'approval_stale', 'The page changed after approval. Review a new action if needed.')
      }
      session.used.add(identity)
    }

    if (tool.name !== 'browser.observe' && tool.name !== 'browser.list_tabs' && tool.name !== 'browser.wait') session.version++
    if ((permission.pagePolicy === 'prepare' || permission.pagePolicy === 'approved' || permission.pagePolicy === 'fixture') && before && !session.lastMutation) {
      session.lastMutation = { url: before.page.url, baseline: before.page.text }
    }
    const result = await toolCall(session, tool, args, signal, permission.pagePolicy)
    if (!result.ok) {
      if (research && navigation) {
        const destination = researchURL(String(args.url ?? ''))
        if (destination) research.visits.set(destination, 'failed')
      }
      return recover(session, signal, result.code, clean(result.message, 240), !research || !navigation, tool.name)
    }
    if (element && result.formState && (tool.name === 'browser.type' || tool.name === 'browser.select')) {
      session.receipts = session.receipts.filter(({ ref }) => ref !== element.ref)
      session.receipts.push({ ref: element.ref, control: element.label, operation: tool.name,
        state: result.formState.changed ? 'applied' : 'already_matched' })
      session.receipts = session.receipts.slice(-12)
    }
    const after = result.observation
      ? session.records.at(-1)
      : tool.name === 'browser.list_tabs'
        ? undefined
        : await observe(
          session, signal, tool.name === 'browser.search',
          session.env.url() === url && formPreparation
            ? before?.focus : undefined,
        )

    if (result.observation && after) {
      session.sourcePage = after

      if (research) {
        await acceptObservation(session, after, signal)
      }
    }
    if (research && tool.name === 'browser.search') {
      const resultsURL = researchURL(session.env.url())
      if (resultsURL) research.searchPages.add(resultsURL)
      if (after) research.searchResults.add(after.id)
    }
    if (research && after && before && research.searchResults.has(before.id) && !navigation) research.searchResults.add(after.id)
    const pageChanged = after && fingerprint(after) !== fingerprint(before)
    if (formPreparation && result.formState?.changed === false && !pageChanged) {
      const repeats = (session.repeated.get(signature) ?? 0) + 1
      session.repeated.set(signature, repeats)
      if (repeats >= 3) return recover(session, signal, 'repeated_action',
        'The field already matches the request. Continue with the remaining steps.', false, tool.name)
    }
    if (result.formState?.changed || pageChanged || (formPreparation && !result.formState)) {
      if (formPreparation) session.repeated.delete(signature)
      session.failures = 0
      session.replans = 0
    }

    return tool.name === 'browser.search'
      ? Boolean(after)
      : true
  }

  async function prepareNativeProcedure(
    session: Session,
    signal: AbortSignal,
  ) {
    const task = session.procedureTask

    if (!task || !deps.procedures) {
      throw new EndRun('Procedural memory is unavailable.')
    }

    if (session.procedureStarted) {
      throw new EndRun(
        'An interrupted procedure cannot be replayed automatically. Start a new explicit task.'
      )
    }

    session.procedureStarted = true

    session.run.plan = [
      'Open the authorized website root.',
      'Resolve and execute the navigation recipe.',
      'Verify the resulting page.',
      'Update local procedural memory.',
    ]

    const criterion = 'Reach the verified navigation destination'

    session.run.criteria = [criterion]

    session.scope.allowSubmission(undefined)

    log(
      session, 'state',
      'Executing native procedure without model requests.',
    )

    const store = deps.procedures()

    try {
      const result = await runProcedureTask(
        task,
        store,
        {
          remaining: () =>
            session.run.budgets.actions -
            session.run.actions,

          async open(url) {
            const success = await action(session, {
              kind: 'action',
              tool: 'browser.navigate',
              args: { url },
            }, signal)

            const record = session.records.at(-1)

            if (
              success !== true ||
              !record ||
              record.version !== session.version ||
              record.page.obstacle ||
              record.page.intervention ||
              session.env.url() !== url
            ) return

            return record.id
          },

          batch: compiled =>
            executeBrowseBatch(
              session, compiled, signal,
            ),

          async verify() {
            const before = session.env.url()

            const fresh = await observe(
              session, signal,
            )

            if (
              !fresh ||
              fresh.version !== session.version ||
              fresh.page.obstacle ||
              fresh.page.intervention ||
              session.env.url() !== before
            ) return

            return before
          },
        },
        signal,
      )

      signal.throwIfAborted()

      if (!result.ok) {
        throw new EndRun(result.message)
      }

      session.run.verified = 1

      const final = session.records.at(-1)

      session.run.evidence = [{
        criterion,
        excerpt:
          final?.page.url ??
          sourceURL(result.destination),
        source: sourceURL(result.destination),
      }]

      if (result.procedure) {
        log(
          session,
          'verification',
          'Procedure verified successfully ' +
            result.procedure.successes +
            ' time(s).',
        )
      }

      const message = result.procedure
        ? result.procedure.successes >= 2
          ? 'Navigation verified. Procedure saved and reliability updated.'
          : 'Navigation verified. Learn it once more before replay.'
        : 'Navigation verified, but procedural memory storage was unavailable or full.'

      finish(
        session,
        'completed',
        message + ' No AI requests were used.',
      )

    } finally {
      store.close()
    }
  }

  async function executeBrowseBatch(
    session: Session,
    decision: BrowseBatch,
    signal: AbortSignal,
  ) {
    // Research already has its own source batching.
    // Private application workflows use dedicated execution.
    if (
      session.research ||
      session.scheduledResearch ||
      session.formTask ||
      session.used.size > 0
    ) {
      await recover(
        session, signal, 'batch_unavailable',
        'Use ordinary actions or the dedicated research workflow.',
        false,
      )
      return
    }

    session.scope.allowSubmission(undefined)

    const result = await runBrowseBatch(
      decision,
      {
        read() {
          const record = session.records.at(-1)
          const url = session.env.url()

          if (
            !record ||
            !url ||
            record.version !== session.version
          ) return

          return {
            record,
            url,
            fingerprint: fingerprint(record),
            remaining:
              session.run.budgets.actions -
              session.run.actions,
          }
        },

        async execute(step) {
          signal.throwIfAborted()

          if (
            session.procedureTask &&
            step.tool === 'browser.navigate' &&
            !isProcedureDestination(
              session.procedureTask.origin,
              String(step.args.url ?? ''),
            )
          ) return false

          const tool = session.env.registry.get(step.tool)
          const parsed = tool?.schema.safeParse(step.args)

          if (!tool || !parsed?.success) return false

          const record = session.records.at(-1)
          const args = parsed.data as Record<string, unknown>
          const url = session.env.url()

          const permission = authorize({
            tool: tool.name,
            args,
            risk: tool.risk,
            objective: session.run.objective,
            url,
            local: session.scope.explicitlyLocal(url),
            element: record?.version === session.version
              ? record.page.elements.find(
                element => element.ref === args.ref
              )
              : undefined,
          })

          // A batch can never trigger a submission approval.
          // It must return control to the planner instead.
          if (permission.kind !== 'allow') return false

          return action(session, step, signal)
        },
      },
      signal,
    )

    const message =
      'Browse batch verified ' +
      result.completed + '/' +
      decision.steps.length + ' steps. ' +
      result.reason

    if (!result.attempted) {
      await recover(
        session, signal, 'batch_stopped',
        message, false,
      )
      return result
    }

    session.last = message
    log(session, 'state', message)
    return result
  }

  async function executeWorkflow(
    session: Session,
    decision: WorkflowDecision,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()

    const initial = session.records.at(-1)
    const address = session.env.url()

    // Keep scheduled research and private application
    // preparation on their existing dedicated paths.
    if (
      session.research ||
      session.scheduledResearch ||
      session.formTask ||
      session.used.size > 0 ||
      !initial ||
      !address ||
      initial.version !== session.version
    ) {
      await recover(
        session, signal, 'workflow_unavailable',
        'Use ordinary actions for this task or obtain a fresh observation.',
        false,
      )
      return
    }

    const compiled = compileWorkflow(
      decision, initial, session.run.objective,
    )

    if (!compiled) {
      await recover(
        session, signal, 'invalid_workflow',
        'Workflow fields must match the latest page and explicitly supplied objective values.',
        false,
      )
      return
    }

    // Reserve one browser action for final verification.
    if (
      session.run.actions + compiled.length * 2 + 1 >
      session.run.budgets.actions
    ) {
      await recover(
        session, signal, 'workflow_budget',
        'The workflow exceeds the remaining action budget. Use a smaller sequence.',
        false,
      )
      return
    }

    // Preflight every proposed operation before any
    // field changes. The normal action path performs
    // the same authorization again at execution time.
    for (const step of compiled) {
      const tool = session.env.registry.get(
        step.action.tool
      )

      const parsed = tool?.schema.safeParse(
        step.action.args
      )

      if (!tool || !parsed?.success) {
        await recover(
          session, signal, 'invalid_workflow',
          'A workflow step has invalid tool arguments.',
          false,
        )
        return
      }

      const permission = authorize({
        tool: tool.name,
        args: parsed.data as Record<string, unknown>,
        risk: tool.risk,
        objective: session.run.objective,
        element: step.control,
        url: address,
        local: session.scope.explicitlyLocal(address),
      })

      if (
        permission.kind !== 'allow' ||
        permission.pagePolicy !== 'prepare'
      ) {
        await recover(
          session, signal, 'workflow_permission',
          'A workflow operation requires separate review.',
          false,
        )
        return
      }
    }

    log(
      session, 'state',
      'Compiled ' + compiled.length +
        ' locally validated workflow steps.',
    )

    // Do not retain an earlier submission permission.
    session.scope.allowSubmission(undefined)

    let completed = 0

    const stop = (reason: string) => {
      session.last =
        'Workflow stopped after ' + completed +
        '/' + compiled.length +
        ' verified steps. ' + reason

      log(session, 'state', session.last)
    }

    for (const step of compiled) {
      signal.throwIfAborted()

      const before = session.records.at(-1)

      const current = before?.page.elements.find(
        item => item.ref === step.control.ref
      )

      if (
        session.env.url() !== address ||
        !before ||
        before.version !== session.version ||
        before.page.obstacle ||
        before.page.intervention ||
        !matchesWorkflowControl(step.control, current)
      ) {
        stop('The page or target changed. Observe before continuing.')
        return
      }

      if (
        step.action.tool === 'browser.select' &&
        !current?.options?.includes(
          String(step.action.args.label)
        )
      ) {
        stop('The requested option is no longer available.')
        return
      }

      if (
        session.run.actions + 3 >
        session.run.budgets.actions
      ) {
        stop('The remaining action budget is too small.')
        return
      }

      // Remove old receipts for this field. A previous
      // success is not evidence of this operation.
      session.receipts = session.receipts.filter(
        receipt => receipt.ref !== step.control.ref
      )

      const succeeded = await action(
        session, step.action, signal,
      )

      if (succeeded !== true) {
        stop('An action failed. Review the latest observation.')
        return
      }

      const after = session.records.at(-1)

      const verifiedControl = after?.page.elements.find(
        item => item.ref === step.control.ref
      )

      const receipt = session.receipts.find(
        item =>
          item.ref === step.control.ref &&
          item.operation === step.action.tool
      )

      // action() already performs a fresh observation.
      // Require actual post-action field confirmation
      // before advancing to the next compiled step.
      if (
        session.env.url() !== address ||
        !after ||
        after.id <= before.id ||
        after.version !== session.version ||
        after.page.obstacle ||
        after.page.intervention ||
        !matchesWorkflowControl(
          step.control, verifiedControl
        ) ||
        verifiedControl?.preparationMatches !== true ||
        !receipt
      ) {
        stop('The resulting field state could not be verified.')
        return
      }

      completed++

      log(
        session, 'verification',
        'Verified workflow step ' + completed +
          '/' + compiled.length + '.',
      )
    }

    session.last =
      'Workflow completed: ' + completed +
      ' verified fields. Review the latest page. ' +
      'No submission was performed.'

    log(session, 'state', session.last)
  }

  async function prepareNativeForm(
    session: Session, signal: AbortSignal,
  ) {
    const form = session.formTask!
    const fields = formFields.filter(field =>
      Boolean(form.values[field])
    )

    session.run.plan = [
      'Open the approved application page.',
      'Match and fill approved form fields.',
      'Verify each successful field operation.',
      'Leave the form open for manual review.',
    ]

    session.run.criteria = fields.map(field =>
      `Fill approved ${formLabels[field]}`
    )

    if (form.attachment) {
      session.run.criteria.push('Attach approved CV locally')
    }

    session.run.verified = 0

    log(
      session, 'state',
      'Preparing approved fields locally without AI requests.',
    )

    if (!session.formOpened) {
      session.formOpened = true

      const opened = await action(session, {
        kind: 'action',
        tool: 'browser.navigate',
        args: { url: form.url },
      }, signal)

      if (opened !== true) {
        throw new EndRun('Could not open the approved form.')
      }
    }

    const verified = new Set<string>()

    for (const field of fields) {
      signal.throwIfAborted()

      if (!sameFormOrigin(session.env.url(), form.url)) {
        throw new EndRun(
          'The browser moved outside the approved website.'
        )
      }

      const record = session.sourcePage

      if (!record || record.version !== session.version) {
        throw new EndRun('A fresh form observation is required.')
      }

      if (record.page.obstacle || record.page.intervention) {
        throw new PauseRun(
          'Complete the website intervention manually, then resume.'
        )
      }

      if (session.run.actions + 2 >
          session.run.budgets.actions) break

      const match = matchApprovedFields(
        form.values, record.page.elements,
      ).find(item => item.field === field)

      if (!match) continue

      const tool = session.env.registry.get(match.operation)
      if (!tool) continue

      // Resolve the installed tool's validated argument shape.
      const keys = match.operation === 'browser.type'
        ? ['text', 'value']
        : ['label', 'option', 'value']

      let args: Record<string, unknown> | undefined

      for (const key of keys) {
        const candidate = {
          ref: match.ref,
          [key]: match.value,
        }

        const parsed = tool.schema.safeParse(candidate)

        if (parsed.success) {
          const data = parsed.data as Record<string, unknown>

          if (data.ref === match.ref &&
              data[key] === match.value) {
            args = candidate
            break
          }
        }
      }

      if (!args) continue

      session.receipts = session.receipts.filter(
        receipt => receipt.ref !== match.ref
      )

      const succeeded = await action(session, {
        kind: 'action',
        tool: match.operation,
        args,
      }, signal)

      if (
        succeeded === true &&
        session.receipts.some(receipt =>
          receipt.ref === match.ref &&
          receipt.operation === match.operation
        )
      ) {
        verified.add(field)
        session.run.verified = verified.size

        log(
          session, 'verification',
          `Browser verified entry of ${formLabels[field]}.`,
        )
      }
    }

    if (form.attachment &&
        !session.attachmentAttempted &&
        session.env.attachCV &&
        session.run.actions + 2 <= session.run.budgets.actions &&
        sameFormOrigin(session.env.url(), form.url)) {

      const record = await observe(session, signal)

      if (
        record &&
        !record.page.obstacle &&
        !record.page.intervention
      ) {
        const control = identifyCVControl(
          record.page.elements
        )

        if (control) {
          session.attachmentAttempted = true
          session.run.actions++

          log(
            session, 'state',
            'Attaching the explicitly approved local PDF.',
          )

          try {
            const attached = await session.env.attachCV({
              ref: control.ref,
              origin: new URL(form.url).origin,
              documentId: form.attachment.documentId,
              sha256: form.attachment.sha256,
            }, AbortSignal.any([
              signal,
              AbortSignal.timeout(10_000),
            ]))

            signal.throwIfAborted()

            if (attached) {
              session.attachmentVerified = true

              log(
                session, 'verification',
                'The native file input retained the selected PDF. Server upload is not verified.',
              )
            }
          } catch {
            signal.throwIfAborted()

            log(
              session, 'state',
              'Attachment could not be verified. Review manually; Orbit will not retry.',
            )
          }
        }
      }
    }

    const missing: string[] = fields
      .filter(field => !verified.has(field))
      .map(field => formLabels[field])

    if (form.attachment) {
      if (session.attachmentVerified) {
        session.run.verified++
      } else {
        missing.push('CV attachment')
      }
    }

    if (missing.length) {
      finish(
        session, 'failed',
        `${verified.size} field(s) verified at entry. ` +
        `Review manually: ${missing.join(', ')}. ` +
        'No submission was performed.',
      )
    } else {
      finish(
        session, 'completed',
        `${verified.size} approved field(s) verified at entry. ` +
        (session.attachmentVerified
          ? 'CV attached locally; server upload is unverified. '
          : '') +
        'Review the complete form manually. Orbit did not activate a submission control.',
      )
    }
  }

  async function complete(session: Session, decision: Extract<Decision, { kind: 'complete' }>, signal: AbortSignal) {
    if (session.research) {
      const exact = decision.evidence.every(({ criterion, excerpt }) => session.run.evidence.some((item) =>
        item.criterion === session.run.criteria[criterion - 1] && item.excerpt === excerpt))
      const required = requiredExcerpts(session.run.objective)
      if (!exact || session.run.verified !== session.run.criteria.length ||
          new Set(decision.evidence.map(({ criterion }) => criterion)).size !== session.run.criteria.length ||
          required.some((phrase) => !session.run.evidence.some(({ excerpt }) => excerpt.includes(phrase)))) {
        return recover(session, signal, 'verification_failed', 'Save verified source evidence for each criterion before completing.', false)
      }
      finish(session, 'completed', 'Research completed with verified source evidence.')
      return
    }
    const nominated = session.records.slice()
    const latest = await observe(session, signal)
    const evidence = verifyEvidence(session.run.criteria, decision.evidence, nominated, latest)
    const required = requiredExcerpts(session.run.objective)
    const mutation = session.lastMutation
    const outcomeChanged = !mutation || !!latest && evidence?.some(({ excerpt }) =>
      latest.page.text.includes(excerpt) && !mutation.baseline.includes(excerpt))
    if (!evidence || !outcomeChanged || required.some((phrase) => !evidence.some(({ excerpt }) => excerpt.includes(phrase)))) {
      return recover(session, signal, 'verification_failed', 'The proposed completion could not be verified against fresh browser evidence.', false)
    }
    session.run.evidence = evidence
    session.run.verified = evidence.length
    log(session, 'verification', `Verified ${evidence.length} completion criteria against browser observations.`)
    finish(session, 'completed', 'Task completed with verified browser evidence.')
  }

  async function drive(session: Session) {
    const segment = new AbortController()
    session.segment = segment
    const signal = AbortSignal.any([segment.signal, session.deadline.signal])
    try {
      if (!session.initialized) {
        phase(session, 'planning', 'Preparing a private browser workspace for this task.')
        await session.env.initialize(signal)
        session.initialized = true
      } else {
        session.version++
        session.receipts = []
        await observe(session, signal)
      }
      if (session.procedureTask) {
        await prepareNativeProcedure(session, signal)
        return
      }

      if (session.formTask) {
        await prepareNativeForm(session, signal)
        return
      }

      while (!terminalRun(session.run.status)) {
        signal.throwIfAborted()
        const decision = await nextDecision(session, signal)
        if (decision === null) continue
        if (!decision) {
          await recover(session, signal, 'invalid_model_response', 'The selected model returned an invalid structured decision.')
          continue
        }
        if (!session.run.criteria.length && decision.kind !== 'plan' && decision.kind !== 'pause' && decision.kind !== 'fail') {
          await recover(session, signal, 'missing_plan', 'The model must establish a plan and completion criteria before acting.')
          continue
        }
        switch (decision.kind) {
          case 'plan':
            if (session.run.criteria.length) {
              session.run.plan = decision.steps.map((step) => clean(step, 180))
              log(session, 'state', 'A repeated plan updated steps only; completion criteria remain unchanged.')
              await observe(session, signal)
              break
            }
            if (
              decision.research ||
              session.scheduledResearch ||
              /^\[deep-research\](?:\s|$)/.test(
                session.run.objective
              )
            ) session.research = { searches: new Set(), visits: new Map(),
              cookies: new Set(), searchResults: new Set(), searchPages: new Set(), reviewed: new Set() }
            session.run.plan = decision.steps.map((step) => clean(step, 180))
            session.run.criteria = decision.criteria.map((criterion) => clean(criterion, 180))
            log(session, 'state', 'Plan and completion criteria established.')
            await observe(session, signal)
            break
          case 'replan':
            if (++session.replans > session.run.budgets.recoveries + 1) {
              throw new EndRun('The model kept revising the plan without browser progress.')
            }
            session.run.plan = decision.steps.map((step) => clean(step, 180))
            log(session, 'state', 'Updated the task plan.')
            break
          case 'search_ranked': {
            if (!session.research) {
              await recover(
                session, signal, 'research_only',
                'Combined searching is available only in read-only research.',
                false,
              )
              break
            }

            const result = await searchThenVisitRanked({
              signal,

              search: () => action(session, {
                kind: 'action',
                tool: 'browser.search',
                args: { query: decision.query },
              }, signal),

              candidates: () => {
                const remaining =
                  session.run.budgets.actions -
                  session.run.actions

                const unmet = Math.max(
                  1,
                  session.run.criteria.length -
                    session.run.verified,
                )

                const allotment = Math.max(
                  1,
                  Math.floor(remaining / (2 * unmet)),
                )

                return rankedSourceURLs(session)
                  .slice(0, allotment)
              },

              canVisit: () =>
                session.run.actions + 2 <=
                  session.run.budgets.actions,

              visitBatch: deepResearchEnabled(session)
                ? urls => readResearchBatch(
                  session, urls, signal,
                )
                : undefined,

              visit: url => action(session, {
                kind: 'action',
                tool: 'browser.navigate',
                args: { url },
              }, signal),
            })

            if (result.searchSucceeded) {
              if (result.attempted > 0) {
                log(
                  session, 'state',
                  `Native research attempted ${result.attempted} ranked source(s) without another model decision.`,
                )
              } else {
                session.last =
                  'No eligible direct ranked sources were available within the remaining budget. Review search leads or use another query.'
              }
            }

            break
          }

          case 'ranked_sources':
          case 'sources': {
            if (!session.research) {
              await recover(session, signal, 'research_only', 'Source batching is available for read-only research.', false)
              break
            }
            const allotment = Math.max(1, Math.floor((session.run.budgets.actions - session.run.actions) /
              (2 * Math.max(1, session.run.criteria.length - session.run.verified))))
            const unique = decision.kind === 'ranked_sources'
              ? rankedSourceURLs(session)
              : [...new Set(decision.urls.map(researchURL).filter(Boolean))]
                .filter(url => !session.research!.visits.has(url))

            if (decision.kind === 'ranked_sources' && unique.length) {
              log(session, 'state',
                `Native ranking selected ${unique.length} direct source candidate(s).`)
            }
            if (!unique.length) {
              await recover(session, signal, 'visited_source', 'Choose a new direct source or search query.', false)
              break
            }
            if (session.run.actions + 2 > session.run.budgets.actions) {
              throw new EndRun('The remaining action budget cannot load and verify another source.')
            }
            if (deepResearchEnabled(session)) {
              await readResearchBatch(
                session,
                unique.slice(0, allotment),
                signal,
              )
            } else {
              for (const url of unique.slice(0, allotment)) {
                if (session.run.actions + 2 > session.run.budgets.actions) break
                await action(session, { kind: 'action', tool: 'browser.navigate', args: { url } }, signal)
              }
            }
            if (session.run.actions + 2 > session.run.budgets.actions) session.last = 'Review the collected observations now; the budget cannot load another source.'
            break
          }
          case 'review':
          case 'reviews': {
            const reviews = decision.kind === 'review'
              ? [decision]
              : decision.reviews
            const seen = new Set<number>()

            for (const review of reviews) {
              signal.throwIfAborted()
              if (seen.has(review.observation)) continue
              seen.add(review.observation)
              const research = session.research
              const record = session.records.find(({ id }) => id === review.observation)
              if (!research || !record || research.searchResults.has(record.id) ||
                  ((record.page.obstacle || record.page.intervention) && review.findings.length > 0)) {
                await recover(session, signal, 'invalid_source', 'Use an available, unobstructed direct source for findings.', false)
                continue
              }
              if (review.relevance === 'irrelevant') {
                if (record.pageKey) research.visits.set(record.pageKey, 'irrelevant')
                session.last = 'Source marked irrelevant. Try another site or a different query.'
                continue
              }
              if (record.pageKey) research.reviewed.add(record.pageKey)
              if (record === session.sourcePage && record.page.obstacle?.kind === 'cookie') {
                await acceptObservation(session, record, signal)
                continue
              }
              const added = recordFindings(session.run, record, review.findings)
              if (added) {
                session.failures = 0
                log(session, 'verification', `Saved ${added} finding(s) with exact source evidence.`)
              } else if (review.findings.length) {
                await recover(session, signal, 'unverified_excerpt', 'No new finding matched the observed source text.', false)
              }
            }
            break
          }
          case 'application_draft':
            await recover(
              session, signal, 'invalid_model_response',
              'Application drafting belongs in the Applications workspace.',
              false,
            )
            break
          case 'skill_recipe': {
            const compiled = compileRecipe(decision)

            log(
              session,
              'state',
              'Executing built-in skill: ' +
                decision.recipe.id + '@' +
                decision.version,
            )

            await executeBrowseBatch(
              session, compiled, signal,
            )

            break
          }
          case 'browse_batch':
            await executeBrowseBatch(
              session, decision, signal,
            )
            break
          case 'workflow':
            await executeWorkflow(
              session, decision, signal,
            )
            break
          case 'action': await action(session, decision, signal); break
          case 'complete': await complete(session, decision, signal); break
          case 'pause': throw new PauseRun(pauseReasons[decision.reason])
          case 'fail': throw new EndRun(failReasons[decision.reason])
        }
      }
    } catch (error) {
      if (terminalRun(session.run.status) || disposed) return
      if (session.intent === 'stop') finish(session, 'cancelled', 'The user stopped this task.')
      else if (session.deadline.signal.aborted) finish(session, 'failed', 'The task reached its time limit.')
      else if (error instanceof PauseRun || session.intent === 'pause') {
        session.env.lock(false)
        session.run.current = undefined
        session.run.approval = undefined
        session.run.pausedReason = error instanceof PauseRun ? error.message : 'Paused by the user. Review the browser before resuming.'
        phase(session, 'paused', session.run.pausedReason)
      } else {
        finish(session, 'failed', error instanceof EndRun ? error.message : 'Orbit could not continue the task.')
      }
    } finally { session.segment = undefined }
  }

  function launch(session: Session) {
    void drive(session).catch(() => {
      // A failing history backend must stop the runner, even if it cannot save
      // its terminal record.
      clearTimeout(session.timer)
      session.env.lock(false)
      if (!terminalRun(session.run.status)) transition(session.run, 'failed')
      session.run.current = undefined
      session.run.approval = undefined
      session.run.endedAt ??= Date.now()
      session.run.durationMs = session.run.endedAt - session.run.startedAt
      session.run.result = session.run.status === 'completed'
        ? 'Browser evidence was verified, but Orbit could not save the run.'
        : 'Task history could not be saved. Review the browser before starting another run.'
      deps.publish(structuredClone(session.run))
    })
  }

  const refuse = (message: string): AgentReply => ({ ok: false, message })
  const busy = () => !!current && !terminalRun(current.run.status) && current.run.status !== 'paused'
  return {
    busy,
    snapshot: () => current ? structuredClone(current.run) : null,
    history: () => deps.store.history(),
    start(
      input: StartInput,
      options?: { scheduledResearch: true },
    ): AgentReply {
      if (disposed || (current && !terminalRun(current.run.status))) return refuse('Stop or finish the existing task before starting another.')
      if (
        /^(groq|gemini|openrouter|auto):/.test(input.model) &&
        /^\s*\[memory(?::|\])/i.test(input.objective)
      ) {
        return refuse('External API providers currently support public tasks only. Choose ChatGPT for personal memory.')
      }
      let procedureTask: ProcedureTask | undefined

      try {
        procedureTask = parseProcedureTask(input.objective)
      } catch {
        return refuse(
          'Use [learn-procedure] https://example.com/ | Careers | Internships, or [replay-procedure] https://example.com/.'
        )
      }

      if (
        procedureTask &&
        (!deps.procedures || options?.scheduledResearch)
      ) {
        return refuse(
          'Procedural tasks require explicit manual execution.'
        )
      }

      if (
        procedureTask &&
        input.allowedHosts.length &&
        !input.allowedHosts.includes(
          new URL(procedureTask.origin).hostname
        )
      ) {
        return refuse(
          'The website is outside your allowed hosts.'
        )
      }

      let formTask: NativeFormTask | undefined

      try {
        formTask = parseFormObjective(input.objective)
      } catch {
        return refuse('Invalid approved application form data.')
      }

      if (!formTask && !procedureTask && !deps.available(input.model)) return refuse('Connect ChatGPT and choose an available model before starting.')

      if (
        options?.scheduledResearch &&
        (formTask ||
          /^\s*\[memory(?::|\])/i.test(input.objective))
      ) {
        return refuse('Scheduled tasks cannot prepare application forms.')
      }

      const scopedInput = formTask ? {
        ...input,
        objective: formTask.url,
        allowedHosts: [new URL(formTask.url).hostname],
      } : procedureTask ? {
        ...input,
        allowedHosts: [
          new URL(procedureTask.origin).hostname
        ],
      } : input

      const scope = createScope(scopedInput)
      const run: AgentRun = { id: randomUUID(), status: 'queued', objective: formTask
          ? `Prepare approved application fields at ${new URL(formTask.url).origin}. No submission.`
          : clean(input.objective, 8000),
        model: formTask
          ? 'native-form'
          : procedureTask
            ? 'native-procedure'
            : input.model,
        budgets: input.budgets, allowedHosts: scopedInput.allowedHosts,
        plan: [], criteria: [], actions: 0, modelRequests: 0,
        providerAttempts: 0, contextSize: 0, failures: 0,
        recoveries: 0, startedAt: Date.now(), verified: 0, events: [], evidence: [] }
      const deadline = new AbortController()
      const timer = setTimeout(() => {
        deadline.abort()
        if (current?.run.id === run.id && !current.segment) finish(current, 'failed', 'The task reached its time limit.')
      }, input.budgets.minutes * 60_000)
      timer.unref()
      current = {
        procedureTask,
        scheduledResearch: options?.scheduledResearch,
        run, scope, formTask, env: deps.environment(scope), deadline, timer, last: '', initialized: false,
        records: [], receipts: [], failures: 0, used: new Set(), repeated: new Map(), version: 0, replans: 0 }
      try {
        log(current, 'state', 'Task queued.')
        current.env.lock(true)
        launch(current)
        return { ok: true, id: run.id }
      } catch {
        clearTimeout(timer)
        current.env.lock(false)
        current = undefined
        return refuse('Orbit could not initialize task history.')
      }
    },
    command(id: string, command: 'pause' | 'resume' | 'stop' | 'approve' | 'deny', approvalId?: string): AgentReply {
      const session = current
      if (!session || session.run.id !== id || terminalRun(session.run.status)) return refuse('This task is no longer active.')
      if (command === 'approve' || command === 'deny') {
        if (!session.approval || session.run.approval?.id !== approvalId || session.intent) return refuse('This approval is no longer active.')
        const answer = session.approval
        session.approval = undefined
        answer(command === 'approve')
      } else if (command === 'stop') {
        session.intent = 'stop'
        if (session.segment) session.segment.abort()
        else finish(session, 'cancelled', 'The user stopped this task.')
      } else if (command === 'pause') {
        if (!session.segment || session.intent) return refuse('This task is already pausing or paused.')
        session.intent = 'pause'
        session.segment.abort()
      } else {
        if (session.run.status !== 'paused' || session.segment) return refuse('This task is not ready to resume.')
        if (session.procedureTask) {
          return refuse(
            'Stop this interrupted procedure and start a new explicit task.'
          )
        }
        if (!session.formTask && !deps.available(session.run.model)) return refuse('Restore the ChatGPT connection and model before resuming.')
        session.intent = undefined
        session.run.pausedReason = undefined
        session.env.lock(true)
        launch(session)
      }
      return { ok: true }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (current && !terminalRun(current.run.status)) {
        current.segment?.abort()
        finish(current, 'cancelled', 'Orbit closed during this task. Review the browser before starting another run.')
      }
      deps.store.close()
    },
  }
}
