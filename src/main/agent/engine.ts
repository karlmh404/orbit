import { randomUUID } from 'node:crypto'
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
import { clean, sourceURL } from './redact'
import type { AgentEnvironment, AgentTool, ToolResult } from './registry'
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
  provider: Pick<ModelProvider, 'stream'>
  environment(scope: scopeFactory): AgentEnvironment
  store: RunStore
  available(model: string): boolean
  publish(run: AgentRun): void
}

interface Session {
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
    phase(session, status, result)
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
    if (session.env.loginRequired()) throw new PauseRun(pauseReasons.authentication)
    if (result.ok) {
      if (!observation) session.last = clean(result.summary, 500)
      if (result.observation) {
        if (result.observation.intervention) throw new PauseRun(pauseReasons[result.observation.intervention])
        const page = sanitizeObservation(result.observation)
        const id = (session.records.at(-1)?.id ?? 0) + 1
        session.records.push({ id, page, version: session.version })
        if (session.records.length > 10) session.records.shift()
        log(session, 'observation', `Observation ${id} · ${page.title || sourceURL(page.url)} · ${page.elements.length} controls.`, tool.name)
      } else {
        log(session, 'tool', session.last, tool.name)
      }
    }
    return result
  }

  async function observe(session: Session, signal: AbortSignal) {
    if (session.env.loginRequired()) throw new PauseRun(pauseReasons.authentication)
    if (!session.env.url()) return
    const tool = session.env.registry.get('browser.observe')
    if (!tool) throw new EndRun('The browser observation tool is unavailable.')
    const result = await toolCall(session, tool, {}, signal, 'observe')
    if (result.ok && result.observation) return session.records.at(-1)
    if (!result.ok) {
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

  async function nextDecision(session: Session, signal: AbortSignal) {
    const { run } = session
    if (run.modelRequests >= Math.min(160, run.budgets.actions * 3 + 6)) {
      throw new EndRun('The model request budget was exhausted before verification.')
    }
    phase(session, 'planning')
    run.current = 'Planning next action'
    run.modelRequests++
    emit(session)
    const turn = await requestDecision(deps.provider, run.model,
      modelContext(run, session.env.registry, session.records, session.last, !run.criteria.length, session.receipts), signal)
    if (turn.kind === 'decision') return turn.decision
    if (turn.kind === 'invalid') return
    if (turn.kind === 'authentication' || !deps.available(run.model)) {
      throw new PauseRun('Reconnect ChatGPT or restore this model in Settings, then resume.')
    }
    if (turn.kind === 'usage_limit') {
      throw new PauseRun('ChatGPT reported a usage limit. Resume when your account has capacity.')
    }
    if (turn.kind === 'rate_limit') await delay(1500 * Math.min(session.failures + 1, 3), undefined, { signal })
    await recover(session, signal, turn.kind === 'rate_limit' ? 'rate_limit' : 'model_request',
      'ChatGPT could not provide the next step. Review the connection if this continues.')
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

  async function action(session: Session, decision: Extract<Decision, { kind: 'action' }>, signal: AbortSignal) {
    const tool = session.env.registry.get(decision.tool)
    const parsed = tool?.schema.safeParse(decision.args)
    if (!tool || !parsed?.success) return recover(session, signal, 'invalid_arguments', 'The model selected an unknown tool or supplied invalid arguments.')
    const args = parsed.data as Record<string, unknown>
    const before = session.records.at(-1)
    const element = before?.page.elements.find(({ ref }) => ref === args.ref)
    const url = session.env.url()
    const permission = authorize({ tool: tool.name, args, risk: tool.risk, objective: session.run.objective,
      element: before?.version === session.version ? element : undefined, url, local: session.scope.explicitlyLocal(url) })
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
      const refreshed = await observe(session, signal)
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
    if (!result.ok) return recover(session, signal, result.code, clean(result.message, 240), true, tool.name)
    if (element && result.formState && (tool.name === 'browser.type' || tool.name === 'browser.select')) {
      session.receipts = session.receipts.filter(({ ref }) => ref !== element.ref)
      session.receipts.push({ ref: element.ref, control: element.label, operation: tool.name,
        state: result.formState.changed ? 'applied' : 'already_matched' })
      session.receipts = session.receipts.slice(-12)
    }
    const after = result.observation ? session.records.at(-1) :
      tool.name === 'browser.list_tabs' ? undefined : await observe(session, signal)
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
  }

  async function complete(session: Session, decision: Extract<Decision, { kind: 'complete' }>, signal: AbortSignal) {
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
      while (!terminalRun(session.run.status)) {
        signal.throwIfAborted()
        const decision = await nextDecision(session, signal)
        if (decision === null) continue
        if (!decision) {
          await recover(session, signal, 'invalid_model_response', 'ChatGPT returned an invalid structured decision.')
          continue
        }
        if (!session.run.criteria.length && decision.kind !== 'plan' && decision.kind !== 'pause' && decision.kind !== 'fail') {
          await recover(session, signal, 'missing_plan', 'The model must establish a plan and completion criteria before acting.')
          continue
        }
        switch (decision.kind) {
          case 'plan':
            if (session.run.criteria.length) {
              await recover(session, signal, 'criteria_changed', 'Completion criteria are fixed after planning.')
              break
            }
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
    start(input: StartInput): AgentReply {
      if (disposed || (current && !terminalRun(current.run.status))) return refuse('Stop or finish the existing task before starting another.')
      if (!deps.available(input.model)) return refuse('Connect ChatGPT and choose an available model before starting.')
      const scope = createScope(input)
      const run: AgentRun = { id: randomUUID(), status: 'queued', objective: clean(input.objective, 8000), model: input.model,
        budgets: input.budgets, allowedHosts: input.allowedHosts, plan: [], criteria: [], actions: 0, modelRequests: 0, failures: 0,
        recoveries: 0, startedAt: Date.now(), verified: 0, events: [], evidence: [] }
      const deadline = new AbortController()
      const timer = setTimeout(() => {
        deadline.abort()
        if (current?.run.id === run.id && !current.segment) finish(current, 'failed', 'The task reached its time limit.')
      }, input.budgets.minutes * 60_000)
      timer.unref()
      current = { run, scope, env: deps.environment(scope), deadline, timer, last: '', initialized: false,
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
        if (!deps.available(session.run.model)) return refuse('Restore the ChatGPT connection and model before resuming.')
        session.intent = undefined
        session.run.pausedReason = undefined
        session.env.lock(true)
        launch(session)
      }
      return { ok: true }
    },
    dispose() {
      disposed = true
      if (current && !terminalRun(current.run.status)) {
        current.segment?.abort()
        finish(current, 'cancelled', 'Orbit closed during this task. Review the browser before starting another run.')
      }
      deps.store.close()
    },
  }
}
