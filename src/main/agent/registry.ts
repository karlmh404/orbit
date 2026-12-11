import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { AgentRisk } from '../../shared/agent'
import type { BrowserCommand, BrowserTab, Observation } from '../../shared/browser'
import { browserArguments } from '../browser/schemas'
import type { PagePolicy } from '../browser/cdp'
import type { createWorkspace } from '../browser/workspace'
import { webURL } from '../browser/urls'
import { clean, safeObservationURL } from './redact'
import type { createScope } from './permissions'

export type ToolResult =
  | { ok: true; observation?: Observation; formState?: { changed: boolean }; summary: string }
  | { ok: false; code: string; message: string }

export interface AgentTool {
  name: string
  description: string
  schema: z.ZodType
  permission: 'browser_read' | 'browser_interact'
  risk: AgentRisk
  timeoutMs: number
  execute(args: Record<string, unknown>, signal: AbortSignal, policy?: PagePolicy): Promise<ToolResult>
}

export interface AgentEnvironment {
  registry: ToolRegistry

  attachCV?(input: {
    ref: string
    origin: string
    documentId: string
    sha256: string
  }, signal: AbortSignal): Promise<boolean>
  initialize(signal: AbortSignal): Promise<void>
  lock(locked: boolean): void
  url(): string
  loginRequired(): boolean
}

export class ToolRegistry {
  private catalog?: unknown[]
  private readonly tools = new Map<string, AgentTool>()
  constructor(tools: AgentTool[]) {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error('Duplicate agent tool name')
      this.tools.set(tool.name, tool)
    }
  }

  get(name: string) { return this.tools.get(name) }
  describe() {
    return this.catalog ??= [...this.tools.values()].map(({ name, description, schema, risk, permission, timeoutMs }) => ({
      name, description, risk, permission, timeoutMs, args: z.toJSONSchema(schema, { unrepresentable: 'any' }),
    }))
  }

  describePhase(phase: 'plan' | 'navigate' | 'research' | 'form' | 'verification' | 'recovery') {
    const names = new Set(['browser.observe'])
    if (phase === 'plan') ['browser.navigate', 'browser.search'].forEach(name => names.add(name))
    if (phase === 'navigate') ['browser.navigate', 'browser.search', 'browser.click', 'browser.scroll'].forEach(name => names.add(name))
    if (phase === 'research') ['browser.search', 'browser.navigate', 'browser.click', 'browser.scroll'].forEach(name => names.add(name))
    if (phase === 'form') ['browser.type', 'browser.select', 'browser.click', 'browser.scroll'].forEach(name => names.add(name))
    if (phase === 'verification') names.add('browser.wait')
    if (phase === 'recovery') ['browser.wait', 'browser.navigate'].forEach(name => names.add(name))
    return this.describe().filter((tool: any) => names.has(tool.name))
  }
}

const descriptions: Record<BrowserCommand, [string, AgentRisk, number]> = {
  'browser.navigate': ['Navigate the agent tab to an absolute HTTP(S) URL.', 'reversible', 26_000],
  'browser.search': ['Search with the configured search engine. Supply a short public query.', 'read_only', 26_000],
  'browser.observe': ['Read prioritized page content and controls. Optional focus finds controls by their labels, even on crowded pages.', 'read_only', 6_000],
  'browser.click': ['Activate a current element reference. Non-link actions generally require review.', 'submission', 6_000],
  'browser.type': ['Replace a field with exact text explicitly provided in the user objective.', 'reversible', 6_000],
  'browser.select': ['Choose a native select option by its exact label.', 'reversible', 6_000],
  'browser.scroll': ['Scroll the document by x/y pixels, or scroll a nested region using an anchorRef from the latest observation.', 'reversible', 6_000],
  'browser.press_key': ['Native key input requires manual intervention in agent mode.', 'sensitive', 6_000],
  'browser.screenshot': ['Screenshots require manual review and are unavailable to the text-only model.', 'sensitive', 6_000],
  'browser.wait': ['Wait for load, navigation, or a bounded duration.', 'read_only', 26_000],
  'browser.list_tabs': ['List tabs opened for this run.', 'read_only', 6_000],
  'browser.open_tab': ['Create another agent-owned tab, optionally navigating it.', 'reversible', 26_000],
  'browser.switch_tab': ['Activate a tab opened for this run.', 'reversible', 6_000],
  'browser.close_tab': ['Close an agent-owned tab, keeping at least one open.', 'reversible', 6_000],
}

type Workspace = Awaited<ReturnType<typeof createWorkspace>>

export function createAgentEnvironment(browser: Workspace, scope: ReturnType<typeof createScope>): AgentEnvironment {
  const owned = new Set<string>()
  const snapshot = () => browser.state()
  const ownedTabs = () => snapshot().tabs.filter((tab) => owned.has(tab.id))
  let target: string | undefined
  const active = () => ownedTabs().find(({ id }) => id === target)
  const useTab = (tab: BrowserTab) => { owned.add(tab.id); target = tab.id }
  const blocked = (code: string, message: string): ToolResult => ({ ok: false, code, message })

  async function execute(name: BrowserCommand, raw: Record<string, unknown>, signal: AbortSignal, pagePolicy?: PagePolicy): Promise<ToolResult> {
    signal.throwIfAborted()
    const { tabId, ...args } = raw
    const id = typeof tabId === 'string' ? tabId : target
    if (id && !owned.has(id)) return blocked('out_of_scope', 'This tab is outside the agent run.')
    if (name === 'browser.list_tabs') {
      return { ok: true, summary: ownedTabs().map((tab) => `${tab.id} ${safeObservationURL(tab.url)}`).join(' · ').slice(0, 1000) || 'No agent tabs are open.' }
    }
    if (name === 'browser.press_key' || name === 'browser.screenshot') {
      return blocked('manual_required', 'This operation requires manual interaction.')
    }
    if (typeof args.url === 'string') {
      const url = webURL(args.url)
      if (!url || !scope.allowsNavigation(url)) return blocked('out_of_scope', 'The destination is outside the allowed browser scope.')
      if ([...url.searchParams.keys()].some((key) => /(?:token|secret|password|credential|cookie|(?:^|_)code$|email)/i.test(key))) {
        return blocked('sensitive_url', 'The destination may contain private authentication parameters.')
      }
    }
    if (name === 'browser.open_tab') {
      if (ownedTabs().length >= 5) return blocked('tab_limit', 'Close an agent tab before opening another.')
      const previous = active()
      const tab = browser.agent.open()
      useTab(tab)
      let result: ToolResult = { ok: true, summary: `Opened agent tab ${tab.id}.` }
      if (typeof args.url === 'string') result = await execute('browser.navigate', { url: args.url, tabId: tab.id }, signal)
      if (args.activate === false && previous && !signal.aborted) {
        await execute('browser.switch_tab', { tabId: previous.id }, signal)
      }
      return result
    }
    if (!id || !ownedTabs().some((tab) => tab.id === id)) return blocked('tab_missing', 'The agent tab was closed. Open a new tab.')
    if (name === 'browser.close_tab' && ownedTabs().length < 2) return blocked('tab_limit', 'Keep at least one agent tab open.')
    if (id !== target && !['browser.switch_tab', 'browser.close_tab'].includes(name)) {
      return blocked('out_of_scope', 'Switch to an agent tab before acting in it.')
    }
    const currentAddress = active()?.url
    if (currentAddress && !['browser.navigate', 'browser.search', 'browser.switch_tab', 'browser.close_tab'].includes(name)) {
      const currentURL = webURL(currentAddress)
      if (!currentURL || !scope.allowsNavigation(currentURL)) {
        return blocked('out_of_scope', 'The current page is outside the task scope. Navigate to an allowed page before acting.')
      }
    }

    if (pagePolicy === 'application_prepare' ||
        pagePolicy === 'prepare' || pagePolicy === 'toggle') scope.prepare(active()?.url ? new URL(active()!.url).origin : '')
    if (pagePolicy === 'approved') scope.allowSubmission(active()?.url ? new URL(active()!.url).origin : undefined)
    try {
      const call = () => browser.agent.execute({ name, args: { ...args, tabId: id } }, { signal, pagePolicy })
      let result: Awaited<ReturnType<typeof call>>
      for (let attempt = 0; ; attempt++) {
        if (name === 'browser.observe') {
          const address = active()?.url
          const current = address && webURL(address)
          if (current && !scope.allowsNavigation(current)) return blocked('out_of_scope', 'The document moved outside the task scope.')
          if (active()?.loading) {
            const ready = await browser.agent.execute({ name: 'browser.wait', args: { tabId: id, until: 'load' } }, { signal })
            if (!ready.ok) return blocked(ready.error.code, ready.error.message)
          }
        }
        result = await call()
        if (name !== 'browser.observe' || result.ok || result.error.code !== 'stale_reference' || attempt >= 1) break
        await delay(80, undefined, { signal })
      }
      if (!result.ok) return blocked(result.error.code, result.error.message)
      if (pagePolicy === 'approved') {
        // Keep the one-origin allowance open for the immediate request initiated
        // by the approved action, then close it before the next decision.
        await delay(400, undefined, { signal })
        const loaded = await browser.agent.execute({ name: 'browser.wait', args: { tabId: id, until: 'load' } }, { signal })
        if (!loaded.ok) return blocked(loaded.error.code, loaded.error.message)
      }
      if (name === 'browser.observe') return { ok: true, observation: result.value as Observation, summary: 'Read the current page.' }
      if ((name === 'browser.type' || name === 'browser.select') && 'changed' in result.value) {
        const { changed } = result.value
        return { ok: true, formState: { changed }, summary: changed
          ? 'The browser verified that the control retained its requested state.'
          : 'The browser verified that the control already matched the request.' }
      }
      if (name === 'browser.switch_tab') target = id
      if (name === 'browser.close_tab') {
        owned.delete(id)
        if (target === id) {
          target = ownedTabs()[0]?.id
          if (target) await browser.agent.execute({ name: 'browser.switch_tab', args: { tabId: target } }, { signal })
        }
      }
      const current = active()?.url
      const url = current ? webURL(current) : undefined
      if (url && !scope.allowsNavigation(url)) return blocked('out_of_scope', 'The page navigated outside the approved scope.')
      if (
        name === 'browser.scroll' &&
        'moved' in result.value
      ) {
        return {
          ok: true,
          summary: result.value.moved
            ? 'The scroll region moved. Inspect the new observation.'
            : 'No scroll movement occurred. The region may be at its boundary.',
        }
      }

      return { ok: true, summary: current ? `Browser action finished at ${clean(safeObservationURL(current), 160)}.` : 'Browser action finished.' }
    } finally { scope.allowSubmission() }
  }

  return {
    registry: new ToolRegistry((Object.keys(descriptions) as BrowserCommand[]).map((name) => {
      const [description, risk, timeoutMs] = descriptions[name]
      return { name, description, risk, timeoutMs, schema: browserArguments[name],
        permission: risk === 'read_only' ? 'browser_read' : 'browser_interact',
        execute: (args, signal, policy) => execute(name, args, signal, policy) }
    })),
    async attachCV(input, signal) {
      const tab = active()

      if (
        !tab ||
        new URL(tab.url).origin !== input.origin
      ) return false

      scope.prepare(input.origin)
      scope.allowSubmission()

      return browser.agent.attachCV({
        ...input,
        tabId: tab.id,
      }, signal)
    },

    async initialize(signal) {
      await browser.agent.reset()
      signal.throwIfAborted()
      useTab(browser.agent.open())
    },
    lock(locked) {
      browser.agent.lock(locked ? scope.network : undefined)
      if (locked && target && active()) void browser.agent.execute({ name: 'browser.switch_tab', args: { tabId: target } })
    },
    url: () => active()?.url ?? '',
    loginRequired: () => !!snapshot().login && snapshot().activeId === target,
  }
}
