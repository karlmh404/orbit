import { consumeAgentMouseEvent } from './input-gate'
import { WebContentsView } from 'electron'
import type { BrowserWindow, WebContents, WebPreferences } from 'electron'
import { randomUUID } from 'node:crypto'
import type { BrowserBounds, BrowserShortcut, BrowserState, BrowserTab } from '../../shared/browser'
import { BrowserFault } from './errors'
import type { BrowserSession } from './session'
import { webURL } from './urls'

const tabLimit = 16
interface Login {
  id: string
  origin: string
  realm: string
  reply: (username?: string, password?: string) => void
}

export interface Tab {
  id: string
  view: WebContentsView
  contents: WebContents
  contentsId: number
  security: BrowserSession
  revision: number
  address: string
  pendingAddress?: string
  error?: string
  login?: Login
}

export function createTabs(window: BrowserWindow, defaultSecurity: BrowserSession, publish: () => void,
  shortcut: (action: BrowserShortcut) => void) {
  const tabs = new Map<string, Tab>()
  let active: string | null = null
  let bounds: BrowserBounds | null = null
  let lastBounds: BrowserBounds = { x: 0, y: 0, width: 900, height: 650 }
  let attached: Tab | undefined
  let suspended = false
  let disposed = false

  const preferences: WebPreferences = {
    nodeIntegration: false, nodeIntegrationInSubFrames: false,
    contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false,
    allowRunningInsecureContent: false, navigateOnDragDrop: false, safeDialogs: true,
    disableHtmlFullscreenWindowResize: true,
  }
  const activeTab = () => active ? tabs.get(active) : undefined

  function layout() {
    if (window.isDestroyed()) return
    const rect = window.getContentBounds()
    const tab = activeTab()
    const width = bounds ? Math.min(bounds.width, rect.width - bounds.x) : 0
    const height = bounds ? Math.min(bounds.height, rect.height - bounds.y) : 0
    const visible = bounds && width > 0 && height > 0 && tab && !tab.login &&
      !tab.error && tab.address && !tab.contents.isDestroyed() ? tab : undefined
    if (attached && attached !== visible) {
      attached.view.setVisible(false)
      window.contentView.removeChildView(attached.view)
      attached = undefined
    }
    if (visible && bounds) {
      const next = { x: bounds.x, y: bounds.y, width, height }
      const current = visible.view.getBounds()
      if (current.x !== next.x || current.y !== next.y || current.width !== width || current.height !== height) {
        visible.view.setBounds(next)
      }
      lastBounds = next
      if (attached !== visible) {
        window.contentView.addChildView(visible.view)
        visible.view.setVisible(true)
        attached = visible
      }
    }
  }

  function changed() {
    layout()
    publish()
  }

  function get(id?: string): Tab {
    const tab = id ? tabs.get(id) : activeTab()
    if (!tab || tab.contents.isDestroyed()) throw new BrowserFault('tab_missing', 'The requested browser tab is no longer open.')
    return tab
  }

  function describe(tab: Tab): BrowserTab {
    const contents = tab.contents
    const history = contents.navigationHistory
    return {
      id: tab.id, title: (tab.address && contents.getTitle() || 'New tab').slice(0, 180),
      url: tab.address, loading: contents.isLoadingMainFrame(),
      canGoBack: history.canGoBack(), canGoForward: history.canGoForward(),
      zoom: Math.round(contents.getZoomFactor() * 100), error: tab.error,
    }
  }

  function cancelLogin(tab: Tab) {
    const login = tab.login
    tab.login = undefined
    login?.reply()
  }

  function remove(tab: Tab, closeContents: boolean) {
    if (!tabs.has(tab.id)) return
    const order = [...tabs.keys()]
    tabs.delete(tab.id)
    tab.security.forget(tab.contentsId)
    cancelLogin(tab)
    if (active === tab.id) {
      const index = order.indexOf(tab.id)
      active = order[index + 1] ?? order[index - 1] ?? null
    }
    changed()
    if (closeContents && !tab.contents.isDestroyed()) tab.contents.close({ waitForBeforeUnload: false })
  }

  function create(activate = true, opener?: Tab, guest?: WebContents, customSecurity?: BrowserSession): Tab {
    const security = customSecurity ?? opener?.security ?? defaultSecurity
    if (suspended || disposed) throw new BrowserFault('busy', 'Browser tabs are temporarily unavailable.')
    if (tabs.size >= tabLimit) throw new BrowserFault('tab_limit', `Orbit supports up to ${tabLimit} open tabs.`)
    // Preserve Chromium's popup opener and session while applying the same security policy.
    const view = guest ? new WebContentsView({ webContents: guest }) : new WebContentsView({ webPreferences: { ...preferences, session: security.partition } })
    view.setBackgroundColor('#ffffff')
    view.setBounds(lastBounds)
    view.setVisible(false)
    const contents = view.webContents
    const tab: Tab = { id: randomUUID(), view, contents, contentsId: contents.id, security, revision: 0, address: '' }
    if (opener) security.inherit(contents.id, opener.contents.id)
    const allowed = (raw: string, subframe = false) => {
      if (raw === 'about:blank' || (subframe && raw === 'about:srcdoc')) return true
      const url = webURL(raw)
      return !!url && security.allowed(url, contents.id)
    }
    contents.on('will-frame-navigate', (event) => {
      if (!allowed(event.url, !event.isMainFrame)) event.preventDefault()
    })
    contents.on('will-redirect', (event) => {
      if (allowed(event.url, !event.isMainFrame)) return
      event.preventDefault()
      if (event.isMainFrame) {
        tab.address = tab.pendingAddress ?? tab.address
        tab.error = 'Orbit blocked the redirect to this address.'
        changed()
      }
    })
    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (security.automated() || !allowed(url) || suspended || disposed || tabs.size >= tabLimit) return { action: 'deny' }
      return {
        action: 'allow', outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: { ...preferences, session: security.partition } },
        createWindow: (options) => {
          // Electron 42 passes Chromium's existing guest here, although the
          // public callback type only declares BrowserWindow options.
          const { webContents } = options as typeof options & { webContents?: WebContents }
          return create(disposition !== 'background-tab', tab, webContents).contents
        },
      }
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument, url }) => {
      if (!isMainFrame) return
      tab.revision++
      if (!isSameDocument) {
        tab.pendingAddress = url
        tab.error = undefined
        cancelLogin(tab)
      }
      changed()
    })
    contents.on('did-navigate', (_event, url) => {
      tab.pendingAddress = undefined
      tab.address = url === 'about:blank' ? '' : url
      const parsed = webURL(url)
      if (parsed) security.grant(contents.id, parsed)
      changed()
    })
    contents.on('did-navigate-in-page', (_event, url, mainFrame) => {
      if (!mainFrame) return
      tab.address = url === 'about:blank' ? '' : url
      changed()
    })
    contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
      if (!mainFrame || code === -3 || (url !== tab.pendingAddress && url !== tab.address)) return
      tab.address = url
      tab.error = 'Chromium could not load this page. Check the address and try again.'
      changed()
    })
    contents.on('render-process-gone', () => {
      tab.revision++
      cancelLogin(tab)
      tab.error = 'This tab stopped responding. Reload the page to recover.'
      changed()
    })
    contents.on('login', (event, details, auth, reply) => {
      event.preventDefault()
      const origin = webURL(details.url)?.origin
      if (!origin || auth.isProxy || !allowed(details.url) ||
          origin !== webURL(tab.pendingAddress ?? tab.address)?.origin) { reply(); return }
      cancelLogin(tab)
      tab.login = { id: randomUUID(), origin, realm: auth.realm.slice(0, 120), reply }
      changed()
    })
    contents.on('page-title-updated', changed)
    contents.on('did-start-loading', changed)
    contents.on('did-stop-loading', () => {
      tab.pendingAddress = undefined
      cancelLogin(tab)
      changed()
    })
    contents.on('destroyed', () => remove(tab, false))
    contents.on('before-mouse-event', (event, mouse) => {
      if (!security.automated()) return

      const permitted = consumeAgentMouseEvent(
        contents,
        mouse,
      )

      if (process.env.ORBIT_POINTER_DIAGNOSTICS === '1') {
        console.log(
          '[Orbit mouse gate]',
          permitted ? 'allowed' : 'blocked',
          mouse.type,
          mouse.x,
          mouse.y,
          mouse.button,
        )
      }

      if (!permitted) event.preventDefault()
    })
    contents.on('before-input-event', (event) => {
      if (security.automated()) event.preventDefault()
    })
    bindShortcuts(contents, shortcut, security.automated)
    tabs.set(tab.id, tab)
    if (activate || !active) active = tab.id
    changed()
    return tab
  }

  function close(id: string) {
    remove(get(id), true)
    if (!active && !suspended && !disposed) create()
    return { closedId: id, activeId: active }
  }

  return {
    create, get, close, describe,
    activate(id: string) { const tab = get(id); active = id; changed(); return tab },
    list(): Pick<BrowserState, 'tabs' | 'activeId'> {
      return { tabs: [...tabs.values()].filter((item) => !item.contents.isDestroyed()).map(describe), activeId: active }
    },
    login() {
      const login = activeTab()?.login
      return login ? { id: login.id, origin: login.origin, realm: login.realm } : undefined
    },
    answerLogin(id: string, credentials?: { username: string; password: string }) {
      const tab = activeTab()
      if (!tab?.login || tab.login.id !== id) throw new BrowserFault('page_unavailable', 'This website sign-in request has expired.')
      const login = tab.login
      tab.login = undefined
      if (credentials) login.reply(credentials.username, credentials.password)
      else login.reply()
      changed()
    },
    clearBounds() { bounds = null; layout() },
    setBounds(rect: BrowserBounds | null) { bounds = rect; layout() },
    layout,
    changed,
    async reset(clear: () => Promise<void>) {
      suspended = true
      try {
        for (const tab of [...tabs.values()]) remove(tab, true)
        await clear()
      } finally {
        suspended = false
        if (!disposed) create()
      }
    },
    dispose() {
      disposed = true
      for (const tab of [...tabs.values()]) remove(tab, true)
    },
  }
}

export type Tabs = ReturnType<typeof createTabs>

export function bindShortcuts(contents: WebContents, dispatch: (shortcut: BrowserShortcut) => void, blocked = () => false) {
  contents.on('before-input-event', (event, input) => {
    if (blocked() || input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing) return
    let action: BrowserShortcut | undefined
    const key = input.key.toLowerCase()
    if ((input.control || input.meta) && !input.alt) {
      switch (key) {
        case 'l': action = 'address'; break
        case 't': action = 'new-tab'; break
        case 'w': action = 'close-tab'; break
        case 'r': action = 'reload'; break
        case 'tab': action = input.shift ? 'previous-tab' : 'next-tab'; break
        case ',': action = 'settings'; break
        case '+': case '=': action = 'zoom-in'; break
        case '-': action = 'zoom-out'; break
        case '0': action = 'zoom-reset'; break
      }
    } else if (input.alt && !input.control && !input.meta) {
      if (key === 'arrowleft') action = 'back'
      if (key === 'arrowright') action = 'forward'
    } else if (key === 'f5') action = 'reload'
    if (action) {
      event.preventDefault()
      dispatch(action)
    }
  })
}
