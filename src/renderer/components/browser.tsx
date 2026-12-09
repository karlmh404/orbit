import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Globe2, LockKeyhole, Minus, Plus, RotateCw, Search, Square, X } from 'lucide-react'
import type { BrowserAPI, BrowserCall, BrowserControl, BrowserState, BrowserTab } from '../../shared/browser'
import { IconButton } from './icon-button'

export const engineLabels = { duckduckgo: 'DuckDuckGo', google: 'Google', bing: 'Bing' }

function useNativeBounds(api: BrowserAPI, ref: RefObject<HTMLDivElement | null>, visible: boolean) {
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || !visible) { void api.bounds(null).catch(() => {}); return }
    let previous = ''
    const sync = () => {
      const box = node.getBoundingClientRect()
      const x = Math.ceil(box.left), y = Math.ceil(box.top)
      const width = Math.max(0, Math.floor(box.right) - x)
      const height = Math.max(0, Math.floor(box.bottom) - y)
      const fingerprint = `${x}:${y}:${width}:${height}`
      if (fingerprint === previous) return
      previous = fingerprint
      void api.bounds({ x, y, width, height }).catch(() => {})
    }
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
      void api.bounds(null).catch(() => {})
    }
  }, [api, ref, visible])
}

function SiteLogin({ login, control }: { login: NonNullable<BrowserState['login']>; control: (command: BrowserControl) => void }) {
  return <form className="settings-card login-card" onSubmit={(event) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    control({ action: 'login', id: login.id, credentials: {
      username: String(data.get('username') ?? ''), password: String(data.get('password') ?? ''),
    } })
    event.currentTarget.reset()
  }}>
    <LockKeyhole size={21} />
    <h2>Website sign-in</h2>
    <p>{login.origin}</p>
    {login.realm && <p>{login.realm}</p>}
    <label>Username <input name="username" autoComplete="username" maxLength={256} required /></label>
    <label>Password <input name="password" type="password" autoComplete="current-password" maxLength={2048} /></label>
    <div className="actions">
      <button type="button" className="secondary" onClick={() => control({ action: 'login', id: login.id })}>Cancel</button>
      <button type="submit" className="send">Sign in</button>
    </div>
  </form>
}

export function BrowserPane({ api, state, visible, resizing, addressRef, notice, control, execute }: {
  api: BrowserAPI
  state?: BrowserState
  visible: boolean
  resizing: boolean
  addressRef: RefObject<HTMLInputElement | null>
  notice?: string
  control: (command: BrowserControl) => void
  execute: (call: BrowserCall) => void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [typed, setTyped] = useState('')
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const tab = state?.tabs.find(({ id }) => id === state.activeId)
  const url = tab?.url ?? ''
  const tabs = state?.tabs ?? []
  const engine = engineLabels[state?.engine ?? 'duckduckgo']
  const busy = !!state?.clearing
  const showingPage = visible && !!url && !tab?.error && !state?.login && !busy
  useNativeBounds(api, viewport, showingPage && !resizing)

  useEffect(() => {
    setEditing(false)
    setQuery('')
  }, [tab?.id])

  function submit(event: FormEvent, address: string) {
    event.preventDefault()
    if (!address.trim()) return
    setEditing(false)
    control({ action: 'address', address })
    addressRef.current?.blur()
  }

  return <section className="browser-pane" aria-label="Browser workspace" hidden={!visible}>
    <div className="tab-bar" inert={!!state?.agentLocked}>
      <div className="tab-list" aria-label="Browser tabs">
        {tabs.map((item) => <BrowserTabButton key={item.id} tab={item} active={item.id === tab?.id} execute={execute} />)}
      </div>
      <IconButton label="New tab" disabled={!state || busy || tabs.length >= 16} onClick={() => execute({ name: 'browser.open_tab', args: {} })}>
        <Plus size={19} />
      </IconButton>
    </div>
    <div className="browser-toolbar" inert={!!state?.agentLocked}>
      <IconButton label="Back" disabled={!tab?.canGoBack} onClick={() => control({ action: 'back' })}><ArrowLeft size={17} /></IconButton>
      <IconButton label="Forward" disabled={!tab?.canGoForward} onClick={() => control({ action: 'forward' })}><ArrowRight size={17} /></IconButton>
      <IconButton label={tab?.loading ? 'Stop loading' : 'Reload'} disabled={!url && !tab?.loading}
        onClick={() => control({ action: tab?.loading ? 'stop' : 'reload' })}>
        {tab?.loading ? <Square size={15} /> : <RotateCw size={17} />}
      </IconButton>
      <form className="address" onSubmit={(event) => submit(event, editing ? typed : url)}>
        {url.startsWith('https:') ? <LockKeyhole size={15} /> : <Globe2 size={16} />}
        <input ref={addressRef} aria-label="Address and search" spellCheck={false} autoComplete="off" disabled={!tab || busy} maxLength={8192}
          value={editing ? typed : url} placeholder={`Search ${engine} or enter a URL`}
          onFocus={(event) => { setTyped(url); setEditing(true); event.currentTarget.select() }}
          onBlur={() => setEditing(false)} onChange={(event) => { setEditing(true); setTyped(event.target.value) }}
          onKeyDown={(event) => { if (event.key === 'Escape') event.currentTarget.blur() }} />
      </form>
      <div className="zoom-controls" aria-label="Browser zoom">
        <IconButton label="Zoom out" disabled={!tab || tab.zoom <= 50} onClick={() => control({ action: 'zoom', direction: 'out' })}><Minus size={16} /></IconButton>
        <button className="zoom-reset" aria-label="Reset zoom" onClick={() => control({ action: 'zoom', direction: 'reset' })} disabled={!tab}>{tab?.zoom ?? 100}%</button>
        <IconButton label="Zoom in" disabled={!tab || tab.zoom >= 200} onClick={() => control({ action: 'zoom', direction: 'in' })}><Plus size={16} /></IconButton>
      </div>
    </div>
    {notice && <div className="browser-notice" role="status">{notice}</div>}
    <div className="browser-viewport" ref={viewport}>
      {visible && !showingPage && <div className="browser-placeholder" inert={!!state?.agentLocked}>
        {busy || !state ? <p role="status">{busy ? 'Clearing website data…' : 'Opening browser…'}</p> :
          state.login ? <SiteLogin key={state.login.id} login={state.login} control={control} /> :
          tab?.error ? <div className="welcome">
            <Globe2 size={32} />
            <h1>Page unavailable</h1>
            <p>{tab.error}</p>
            <button className="secondary" onClick={() => control({ action: 'reload' })}><RotateCw size={16} /> Reload page</button>
          </div> : <div className="welcome">
            <div className="welcome-icon"><Globe2 size={35} strokeWidth={1.35} /></div>
            <h1>Explore the web</h1>
            <form className="welcome-search" onSubmit={(event) => submit(event, query)}>
              <Search size={19} />
              <input aria-label="Search the web" placeholder={`Search ${engine} or enter a URL`} maxLength={8192}
                value={query} onChange={(event) => setQuery(event.target.value)} />
              <IconButton label="Go" type="submit" disabled={!query.trim()}><ArrowUpRight size={18} /></IconButton>
            </form>
            <div className="welcome-hint"><kbd>Ctrl</kbd><kbd>L</kbd><span>Focus address bar</span></div>
          </div>}
      </div>}
    </div>
    <footer className="browser-footer">
      <span>{state?.agentLocked ? 'Agent controls browser' : tab?.loading ? 'Loading page…' : tab?.error ? 'Page unavailable' : tab?.url ? 'Page ready' : 'New tab'}</span>
      {state?.download && <span className="download-status" role="status">
        <ArrowDownToLine size={14} /> {state.download.name} · {state.download.status === 'pending' ? 'Download in progress' : state.download.status}
      </span>}
    </footer>
  </section>
}

function BrowserTabButton({ tab, active, execute }: { tab: BrowserTab; active: boolean; execute: (call: BrowserCall) => void }) {
  return <div className={`browser-tab ${active ? 'selected' : ''}`}>
    <button className="tab-select" type="button" aria-pressed={active} title={tab.title}
      onClick={() => execute({ name: 'browser.switch_tab', args: { tabId: tab.id } })}>
      {tab.loading ? <span className="spinner" aria-label="Loading" /> : <Globe2 size={15} />}
      <span>{tab.title}</span>
    </button>
    <IconButton label={`Close tab: ${tab.title}`} onClick={() => execute({ name: 'browser.close_tab', args: { tabId: tab.id } })}><X size={15} /></IconButton>
  </div>
}
