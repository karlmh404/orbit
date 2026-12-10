import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserCall, BrowserCommand, BrowserOutputs, BrowserResult, SearchEngine } from '../../shared/browser'
import { pageAction, pressKey, screenshot } from './cdp'
import type { PagePolicy } from './cdp'
import { BrowserFault, failure } from './errors'
import { navigate, waitForPage } from './navigation'
import { toolSchema } from './schemas'
import type { BrowserSession } from './session'
import type { Tab, Tabs } from './tabs'
import { requireWebURL, searchURL } from './urls'

type Options = { signal?: AbortSignal; pagePolicy?: PagePolicy }

type Output = BrowserOutputs[BrowserCommand]

export function createBrowserTools(tabs: Tabs, engine: () => SearchEngine) {
  const running = new Map<string, AbortController>()
  const pending = new Set<AbortController>()

  async function bounded<T>(tab: Tab, timeout: number, caller: AbortSignal | undefined, exclusive: boolean,
    run: (signal: AbortSignal, deadline: number) => Promise<T>): Promise<T> {
    if (exclusive && running.has(tab.id)) throw new BrowserFault('busy', 'Another browser operation is running in this tab.')
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout), ...(caller ? [caller] : [])])
    const deadline = Date.now() + timeout
    if (exclusive) running.set(tab.id, controller)
    pending.add(controller)
    let abort: (() => void) | undefined
    try {
      signal.throwIfAborted()
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      })
      return await Promise.race([run(signal, deadline), cancelled])
    } finally {
      if (abort) signal.removeEventListener('abort', abort)
      if (running.get(tab.id) === controller) running.delete(tab.id)
      pending.delete(controller)
    }
  }

  function go(tab: Tab, url: URL, caller?: AbortSignal, timeout = 25_000) {
    return bounded(tab, timeout, caller, true, async (signal) => {
      try { await navigate(tab, url, tab.security, signal) }
      catch (error) {
        if (!tab.contents.isDestroyed() && tab.address === url.href && !tab.contents.getURL() &&
            !tab.error && !signal.aborted) {
          tab.error = 'Chromium could not load this address.'
          tabs.changed()
        }
        throw error
      }
      return tabs.describe(tab)
    })
  }

  async function dispatch(call: BrowserCall, caller?: AbortSignal, pagePolicy?: PagePolicy): Promise<Output> {
    switch (call.name) {
      case 'browser.list_tabs': return tabs.list()
      case 'browser.open_tab': {
        const url = call.args.url ? requireWebURL(call.args.url) : undefined
        const tab = tabs.create(call.args.activate)
        return url ? go(tab, url, caller) : tabs.describe(tab)
      }
      case 'browser.switch_tab': return tabs.describe(tabs.activate(call.args.tabId))
      case 'browser.close_tab':
        running.get(call.args.tabId)?.abort()
        return tabs.close(call.args.tabId)
      case 'browser.navigate': return go(tabs.get(call.args.tabId), requireWebURL(call.args.url), caller)
      case 'browser.search': return go(tabs.get(call.args.tabId), searchURL(engine(), call.args.query), caller)
      case 'browser.wait': {
        const args = call.args
        const tab = tabs.get(args.tabId)
        return bounded(tab, 25_000, caller, false, async (signal) => {
          if (args.until === 'duration') await delay(args.ms, undefined, { signal })
          else await waitForPage(tab, signal, args.until === 'navigation' ? args.sinceUrl : undefined)
          return tabs.describe(tabs.get(tab.id))
        })
      }
      default: {
        const tab = tabs.get(call.args.tabId)
        return bounded(tab, 5_000, caller, true, async (signal, deadline) => {
          if (call.name === 'browser.press_key') return pressKey(tab, call.args.key, signal)
          if (call.name === 'browser.screenshot') return screenshot(tab, signal)
          const revision = tab.revision

          const result = await pageAction<Output>(
            tab,
            call.name.slice('browser.'.length),
            { ...call.args, agent: pagePolicy },
            signal,
            deadline,
          )

          if (
            call.name === 'browser.click' &&
            pagePolicy === 'link'
          ) {
            // A link click must not release the tab's
            // operation lock before navigation settles.
            await waitForPage(
              tab, signal, undefined, revision,
            )
          }

          return result
        })
      }
    }
  }

  function toFailure(error: unknown, caller?: AbortSignal) {
    if (caller?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return failure(new BrowserFault('cancelled', 'The browser operation was cancelled.'))
    }
    if (error instanceof Error && error.name === 'TimeoutError') {
      return failure(new BrowserFault('timeout', 'The browser operation timed out.'))
    }
    return failure(error)
  }

  async function execute<K extends BrowserCommand>(call: BrowserCall<K>, options?: Options): Promise<BrowserResult<BrowserOutputs[K]>>
  async function execute(call: unknown, options?: Options): Promise<BrowserResult<Output>>
  async function execute(call: unknown, options?: Options): Promise<BrowserResult<Output>> {
    const parsed = toolSchema.safeParse(call)
    if (!parsed.success) return failure(new BrowserFault('invalid_arguments', 'The browser tool received invalid arguments.'))
    try {
      options?.signal?.throwIfAborted()
      return { ok: true, value: await dispatch(parsed.data, options?.signal, options?.pagePolicy) }
    } catch (error) { return toFailure(error, options?.signal) }
  }

  function cancel(tabId: string) {
    running.get(tabId)?.abort()
    running.delete(tabId)
  }

  return {
    execute,
    openAgentTab: (security: BrowserSession) => tabs.describe(tabs.create(true, undefined, undefined, security)),
    async address(input: URL) {
      try {
        const tab = tabs.get()
        cancel(tab.id)
        return { ok: true as const, value: await go(tab, input, undefined, 120_000) }
      }
      catch (error) { return toFailure(error) }
    },
    cancel,
    cancelAll() { for (const request of pending) request.abort() },
  }
}
