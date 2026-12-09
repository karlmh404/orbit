import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { BookOpen, Columns2, Globe2, History, ListTodo, MessageSquare, Orbit, PanelLeftClose, PanelLeftOpen, Settings2 } from 'lucide-react'
import type { AccountState, OrbitAPI } from '../../shared/orbit'
import type { BrowserCall, BrowserControl, BrowserResult, BrowserShortcut, BrowserState } from '../../shared/browser'
import { BrowserPane } from './browser'
import { MemoryPanel } from './memory'
import { ApplicationsPanel } from './applications'
import { Briefcase } from 'lucide-react'
import { IconButton } from './icon-button'
import { Settings } from './settings'

const sections = [
  { id: 'workspace', label: 'Workspace', icon: Globe2 },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
  { id: 'memory', label: 'Memory', icon: BookOpen },
  { id: 'applications', label: 'Applications', icon: Briefcase },
  { id: 'history', label: 'History', icon: History },
  { id: 'settings', label: 'Settings', icon: Settings2 },
] as const
export type Section = typeof sections[number]['id']
type View = 'split' | 'browser' | 'chat'

export function Workspace({ api, account, section, selectSection, settings, chat, history, openAgent, taskId }: {
  api: OrbitAPI; account?: AccountState; section: Section; selectSection: (section: Section) => void;
  settings: ReactNode; chat: ReactNode; history: ReactNode; openAgent(): void; taskId?: string
}) {
  const [state, setState] = useState<BrowserState>()
  const [notice, setNotice] = useState<string>()
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 850)
  const [view, setView] = useState<View>('split')
  const [chatWidth, setChatWidth] = useState(368)
  const [resizing, setResizing] = useState(false)
  const request = useRef(0)
  const address = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const latest = useRef<BrowserState | undefined>(undefined)
  const browserVisible = section === 'workspace' && view !== 'chat'
  const chatVisible = section === 'workspace' && view !== 'browser'
  const selected = sections.find(({ id }) => id === section)!
  const accountLabel = account?.sharing ? 'Connected' : account?.status === 'connecting' ? 'Connecting' : 'Connect ChatGPT'

  useEffect(() => {
    let live = true
    let received = false
    const apply = (value: BrowserState) => { latest.current = value; setState(value) }
    const unsubscribe = api.browser.onState((value) => { received = true; apply(value) })
    void api.browser.state().then((value) => {
      if (live && !received) apply(value)
    }).catch(() => { if (live) setNotice('The browser workspace could not start.') })
    return () => { live = false; unsubscribe() }
  }, [api])

  useEffect(() => {
    if (taskId) setView('split')
  }, [taskId])

  async function perform(action: () => Promise<BrowserResult<unknown>>) {
    const id = ++request.current
    setNotice(undefined)
    try {
      const result = await action()
      if (!result.ok && id === request.current) setNotice(result.error.message)
      return result.ok
    } catch {
      if (id === request.current) setNotice('Orbit could not reach Chromium.')
      return false
    }
  }

  const control = (command: BrowserControl) => perform(() => api.browser.control(command))
  const execute = (call: BrowserCall) => perform(() => api.browser.execute(call))

  useEffect(() => api.browser.onShortcut((action: BrowserShortcut) => {
    const browser = latest.current
    if (action === 'settings') { selectSection('settings'); return }
    if (browser?.agentLocked) return
    if (action === 'address' || action === 'new-tab') {
      selectSection('workspace')
      if (view === 'chat') setView('split')
      if (action === 'new-tab') void execute({ name: 'browser.open_tab', args: {} }).then(() => address.current?.focus())
      else requestAnimationFrame(() => address.current?.focus())
      return
    }
    if (!browser || !browser.activeId || section !== 'workspace' || view === 'chat') return
    if (action === 'close-tab') { void execute({ name: 'browser.close_tab', args: { tabId: browser.activeId } }); return }
    if (action === 'next-tab' || action === 'previous-tab') {
      const index = browser.tabs.findIndex(({ id }) => id === browser.activeId)
      const next = browser.tabs[(index + (action === 'next-tab' ? 1 : browser.tabs.length - 1)) % browser.tabs.length]
      if (next) void execute({ name: 'browser.switch_tab', args: { tabId: next.id } })
      return
    }
    if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') {
      const direction = action === 'zoom-in' ? 'in' : action === 'zoom-out' ? 'out' : 'reset'
      void control({ action: 'zoom', direction })
      return
    }
    void control({ action })
  }), [api, section, selectSection, view])

  function resize(value: number) {
    const width = grid.current?.clientWidth ?? 900
    setChatWidth(Math.max(276, Math.min(640, width - 300, value)))
  }

  return <div className="shell">
    <header className="top">
      <div className="wordmark"><span className="brand-icon"><Orbit size={21} /></span>Orbit</div>
      <span className="top-divider" />
      <span className="top-label">{selected.label}</span>
      <div className="view-switch" aria-label="Workspace layout">
        <IconButton label="Split view" aria-pressed={section === 'workspace' && view === 'split'}
          onClick={() => { selectSection('workspace'); setView('split') }}><Columns2 size={18} /></IconButton>
        <IconButton label="Browser only" aria-pressed={section === 'workspace' && view === 'browser'}
          onClick={() => { selectSection('workspace'); setView('browser') }}><Globe2 size={18} /></IconButton>
        <IconButton label="Chat only" aria-pressed={section === 'workspace' && view === 'chat'}
          onClick={() => { selectSection('workspace'); setView('chat') }}><MessageSquare size={18} /></IconButton>
      </div>
      <button className="account-status" aria-label={accountLabel} title={accountLabel} onClick={() => selectSection('settings')}>
        <span className={`status-dot ${account?.sharing ? 'online' : ''}`} /> <span className="account-status-label">{accountLabel}</span>
      </button>
    </header>
    <div className="shell-body">
      <aside className={`rail ${collapsed ? 'collapsed' : ''}`}>
        <nav aria-label="Orbit navigation">
          {sections.map(({ id, label, icon: Icon }) => <button key={id} className={section === id ? 'selected' : ''}
            aria-label={label} aria-current={section === id ? 'page' : undefined} title={collapsed ? label : undefined}
            onClick={() => { setNotice(undefined); selectSection(id) }}>
            <Icon size={18} /> {!collapsed && <span>{label}</span>}
          </button>)}
        </nav>
        <button className="rail-toggle" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
          title={collapsed ? 'Expand navigation' : 'Collapse navigation'} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />} {!collapsed && <span>Collapse</span>}
        </button>
      </aside>

      <div className="content">
        {section === 'settings' && <Settings browser={state} control={control} notice={notice}>{settings}</Settings>}
        {section === 'history' && history}
        {section === 'tasks' && <main className="future"><ListTodo size={32} /><h1>Browser tasks</h1>
          <button className="secondary" onClick={openAgent}>{taskId ? 'Open current task' : 'Open Agent'}</button>
        </main>}
        {section === 'memory' && <MemoryPanel api={api.memory} />}
        {section === 'applications' &&
          <ApplicationsPanel api={api} account={account} openAgent={openAgent} />}
        <div ref={grid} className={`workspace-grid ${view}`} hidden={section !== 'workspace'}
          style={{ '--chat-width': `${chatWidth}px` } as CSSProperties}>
          <BrowserPane api={api.browser} state={state} visible={browserVisible} resizing={resizing} addressRef={address} notice={notice} control={control} execute={execute} />
          <div className="resize-handle" hidden={!browserVisible || !chatVisible} role="separator" aria-label="Resize conversation"
            aria-orientation="vertical" aria-valuemin={276} aria-valuemax={640} aria-valuenow={chatWidth} tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.currentTarget.setPointerCapture(event.pointerId)
              setResizing(true)
            }}
            onLostPointerCapture={() => setResizing(false)}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId) && grid.current) {
                resize(grid.current.getBoundingClientRect().right - event.clientX)
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault()
                resize(chatWidth + (event.key === 'ArrowLeft' ? 24 : -24))
              }
            }} />
          <div className="chat-slot" hidden={!chatVisible}>{chat}</div>
        </div>
      </div>
    </div>
  </div>
}
