import { BrowserFault } from './errors'
import type { BrowserSession } from './session'
import type { Tab } from './tabs'

export async function navigate(tab: Tab, url: URL, session: BrowserSession, signal: AbortSignal) {
  if (!session.grant(tab.contents.id, url)) {
    throw new BrowserFault('blocked_url', 'This address is reserved for Orbit’s local services.')
  }
  signal.throwIfAborted()
  const cancel = () => { if (!tab.contents.isDestroyed()) tab.contents.stop() }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await tab.contents.loadURL(url.href)
    if (tab.error) throw new BrowserFault('navigation_failed', tab.error)
  } catch {
    signal.throwIfAborted()
    if (tab.contents.isDestroyed()) throw new BrowserFault('tab_missing', 'The tab was closed during navigation.')
    // Chromium reports an aborted navigation when it hands a response to Downloads.
    throw new BrowserFault('navigation_failed', tab.error ?? 'Navigation stopped or did not load a web page.')
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export function browserNavigation(tab: Tab, action: 'back' | 'forward' | 'reload' | 'stop') {
  const contents = tab.contents
  const history = contents.navigationHistory
  if (action === 'back' && history.canGoBack()) history.goBack()
  if (action === 'forward' && history.canGoForward()) history.goForward()
  if (action === 'reload' && tab.address) {
    // A provisional failure can leave about:blank as the committed document.
    if (tab.error && contents.getURL() !== tab.address) return 'retry'
    contents.reload()
  }
  if (action === 'stop') contents.stop()
}

export function waitForPage(
  tab: Tab,
  signal: AbortSignal,
  sinceUrl?: string,
  sinceRevision?: number,
): Promise<void> {
  const { contents } = tab
  return new Promise((resolve, reject) => {
    function finish(error?: unknown) {
      signal.removeEventListener('abort', abort)
      contents.off('did-stop-loading', check)
      contents.off('did-navigate-in-page', check)
      contents.off('destroyed', destroyed)
      if (error) reject(error)
      else resolve()
    }
    function check() {
      if (contents.isDestroyed()) { destroyed(); return }
      if (contents.isLoadingMainFrame()) return
      if (tab.error) { finish(new BrowserFault('navigation_failed', tab.error)); return }
      if (sinceUrl !== undefined && contents.getURL() === sinceUrl) return

      if (sinceRevision !== undefined) {
        // Do not mistake the old, fully loaded document
        // for the destination of a just-dispatched link.
        if (tab.revision === sinceRevision) return
        if (tab.pendingAddress) return
      }

      finish()
    }
    function abort() { finish(signal.reason) }
    function destroyed() { finish(new BrowserFault('tab_missing', 'The tab was closed while waiting.')) }
    signal.addEventListener('abort', abort, { once: true })
    contents.on('did-stop-loading', check)
    contents.on('did-navigate-in-page', check)
    contents.on('destroyed', destroyed)
    if (signal.aborted) abort()
    else check()
  })
}
