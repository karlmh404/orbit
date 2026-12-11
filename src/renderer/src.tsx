import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowDownLeft, ArrowUp, CircleHelp, KeyRound, MessageSquare, Plus, RefreshCw, ShieldCheck, Square } from 'lucide-react'
import { ChatGPTUsageIndicator, ContinueWithChatGPTButton } from '@siwc/react'
import '@siwc/react/styles.css'
import './styles.css'
import { Workspace } from './components/workspace'
import { ProviderSettings } from './components/providers'
import type { GroqState } from '../shared/providers'
import type { Section } from './components/workspace'
import { AgentHistoryPanel, AgentPanel, useAgent } from './components/agent'
import { terminalRun } from '../shared/agent'
import { IconButton } from './components/icon-button'
import type { AccountState, ChatResult, Message, OrbitAPI } from '../shared/orbit'

declare global {
  interface Window { orbit: OrbitAPI }
}

interface Turn {
  prompt: string
  response: string
  status: 'streaming' | ChatResult['kind']
  message?: string
}

const api = window.orbit
const bridgeError = 'Orbit could not reach its desktop process. Reopen the app and try again.'

function App() {
  const [mode, setMode] = useState<'chat' | 'agent'>('chat')
  const task = useAgent(api.agent)
  const taskActive = !!task && !terminalRun(task.status)
  const taskLocked = taskActive && task.status !== 'paused'
  const [section, selectSection] = useState<Section>('workspace')
  const [account, setAccount] = useState<AccountState>()
  const [model, setModel] = useState('')
  const [agentModel, setAgentModel] = useState('')
  const [groq, setGroq] = useState<GroqState>()
  const [gemini, setGemini] = useState<GroqState>()
  const [openrouter, setOpenrouter] = useState<GroqState>()

  useEffect(() => {
    void api.groq.state().then(setGroq).catch(() => {})
    void api.gemini.state().then(setGemini).catch(() => {})
    void api.openrouter.state().then(setOpenrouter).catch(() => {})
  }, [])

  const agentAccount = account ? {
    ...account,
    sharing: account.sharing ||
      !!groq?.models.length ||
      !!gemini?.models.length ||
      !!openrouter?.models.length,
    models: [
      ...((groq?.models.length || openrouter?.models.length)
        ? [{ slug: 'auto:free', displayName: 'Auto — Free (public tasks)' }]
        : []),
      ...(groq?.models ?? []),
      ...(gemini?.models ?? []),
      ...(openrouter?.models ?? []),
      ...account.models,
    ],
  } : undefined

  const selectedAgentModel =
    agentAccount?.models.find(
      item => item.slug === agentModel
    )?.slug ?? agentAccount?.models[0]?.slug ?? ''
  const [draft, setDraft] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [notice, setNotice] = useState<string>()
  const active = useRef<string | undefined>(undefined)
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)

  useEffect(() => {
    let live = true
    let receivedUpdate = false
    const offState = api.onState((next) => {
      receivedUpdate = true
      setAccount(next)
    })
    const offDelta = api.onDelta(({ id, text }) => {
      if (active.current !== id) return
      setTurns((current) => current.map((turn, index) =>
        index === current.length - 1 ? { ...turn, response: turn.response + text } : turn))
    })
    void api.state().then((next) => {
      if (live && !receivedUpdate) setAccount(next)
    }).catch(() => { if (live) setNotice(bridgeError) })
    return () => { live = false; offState(); offDelta() }
  }, [])

  useEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [turns])

  const selectedModel = account?.models.find(({ slug }) => slug === model)?.slug ?? account?.models[0]?.slug ?? ''
  const connected = account?.status === 'connected'
  const ready = connected && account.sharing
  const awaitingSignIn = account?.status === 'connecting'
  const canReconnect = ['invalid_token', 'invalid_api_key', 'sharing_not_enabled', 'sign_in_required'].includes(account?.issue?.code ?? '')
  const canSend = ready && selectedModel && !account.busy && !running && !taskLocked && draft.trim()

  async function run(action: () => Promise<unknown>) {
    setNotice(undefined)
    try { await action() } catch { setNotice(bridgeError) }
  }

  async function manageUsage() {
    await run(async () => {
      if (!await api.manageUsage()) setNotice('Orbit could not open your browser. Open ChatGPT Settings → Usage in your browser.')
    })
  }

  async function send() {
    if (!canSend || active.current) return
    const id = crypto.randomUUID()
    const prompt = draft.trim()
    const previous = turns.filter((turn) => turn.status === 'completed').slice(-20)
    const messages: Message[] = [{ role: 'user', content: prompt }]
    let length = prompt.length
    for (const turn of previous.reverse()) {
      length += turn.prompt.length + turn.response.length
      if (length > 128_000 || turn.response.length > 64_000) break
      messages.unshift({ role: 'user', content: turn.prompt }, { role: 'assistant', content: turn.response })
    }
    active.current = id
    follow.current = true
    setNotice(undefined)
    setDraft('')
    setRunning(true)
    setTurns((current) => [...current, { prompt, response: '', status: 'streaming' }])
    const result = await api.chat({ id, model: selectedModel, messages }).catch((): ChatResult =>
      ({ kind: 'failed', issue: { code: 'ipc_error', message: bridgeError } }))
    active.current = undefined
    setRunning(false)
    setStopping(false)
    setTurns((current) => current.map((turn, index) => {
      if (index !== current.length - 1) return turn
      if (result.kind === 'completed') return { ...turn, response: result.text, status: result.kind }
      return { ...turn, status: result.kind, message: result.kind === 'stopped' ? 'Response stopped' : result.issue.message }
    }))
  }

  async function stop() {
    const id = active.current
    if (!id) return
    setStopping(true)
    try { await api.stop(id) } catch { setStopping(false); setNotice(bridgeError) }
  }

  const accountSettings = (
    <section className="settings-card account-panel" aria-label="ChatGPT account">
      <div className="account-copy">
        <h2><KeyRound size={20} /> {ready ? 'ChatGPT account' : connected ? 'Enable ChatGPT access' :
          account?.status === 'reauth_required' && account.secureStorage ? 'Reconnect ChatGPT' : 'Connect to ChatGPT'}</h2>
        <p>{ready ? (account.identity ?? 'Connected') :
          'Connect your account to discover available models and chat directly from Orbit.'}</p>
      </div>
      {account && !account.secureStorage && !account.busy &&
        <div className="alert" role="alert">Unlock a supported system keyring, then restart Orbit to connect securely.</div>}
      {notice && <div className="alert" role="alert">{notice}</div>}
      {account?.issue && !turns.some((turn) => turn.status === 'failed' && turn.message === account.issue?.message) &&
        <div className="alert" role="alert">{account.issue.message}</div>}
      {!account ? <p role="status">Checking connection…</p> : ready ? (
        <div className="account-actions">
          <ChatGPTUsageIndicator source="unknown" limitReached={account.limited} onManageUsage={() => void manageUsage()} />
          {canReconnect && <button className="secondary" disabled={account.busy || running || taskLocked}
            onClick={() => void run(api.signIn)}>Reconnect ChatGPT</button>}
          <button className="secondary" disabled={account.busy || running || taskLocked} onClick={() => void run(async () => {
            await api.disconnect()
            if (!(await api.state()).sharing) {
              setTurns([])
              setDraft('')
              setModel('')
            }
          })}>Disconnect</button>
        </div>
      ) : (
        <div className="account-actions">
          {awaitingSignIn ? <>
            <p role="status">Complete sign-in in your browser, then return to Orbit.</p>
            <button className="secondary" onClick={() => void run(api.cancelSignIn)}>Cancel sign-in</button>
          </> : <>
            <ContinueWithChatGPTButton appearance="black" disabled={!account.secureStorage || account.busy || taskLocked}
              onClick={() => void run(api.signIn)} />
            {connected && <button className="secondary" disabled={account.busy || taskLocked}
              onClick={() => void run(api.disconnect)}>Disconnect</button>}
          </>}
          <div className="security"><ShieldCheck size={16} /> Credentials are encrypted by your system keyring.</div>
        </div>
      )}
    </section>
  )
  const conversation = <section className="chat-panel" aria-label="Conversation">
      <header className="conversation-title">
        <div className="mode-selector" aria-label="Conversation mode">
          <button type="button" aria-pressed={mode === 'chat'} onClick={() => setMode('chat')}>Chat</button>
          <button type="button" aria-pressed={mode === 'agent'} onClick={() => setMode('agent')}>Agent{taskActive && <span className="status-dot online" />}</button>
        </div>
        {mode === 'chat' && <IconButton label="New chat" disabled={!turns.length || running}
          onClick={() => { setTurns([]); setDraft(''); setNotice(undefined) }}><Plus size={18} /></IconButton>}
      </header>
      {mode === 'agent' ? <AgentPanel api={api.agent} task={task} account={agentAccount} model={selectedAgentModel}
        selectModel={setAgentModel} chatRunning={running} settings={() => selectSection('settings')} /> :
        ready ? <><div className="chat-header">
        <div className="model-controls">
          <label htmlFor="model">Model</label>
          <select id="model" value={selectedModel} disabled={!account.models.length || running}
            onChange={(event) => setModel(event.target.value)}>
            {!account.models.length && <option value="">{account.catalog === 'loading' ? 'Loading models…' : 'No models available'}</option>}
            {account.models.map((item) => <option key={item.slug} value={item.slug}>{item.displayName}</option>)}
          </select>
          <button className="icon-button" disabled={account.busy || account.catalog === 'loading' || running}
            title="Refresh models" aria-label="Refresh models" onClick={() => void run(api.refreshModels)}><RefreshCw size={16} /></button>
        </div>
      </div>
      {taskLocked && <div className="chat-notice alert" role="status">Pause or stop the current task before chatting.
        <button className="secondary" onClick={() => setMode('agent')}>Open Agent</button>
      </div>}
      {notice && <div className="chat-notice alert" role="alert">{notice}</div>}
      <div className="feed" ref={feed} onScroll={(event) => {
        const node = event.currentTarget
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
      }}>
        {!turns.length && <div className="empty">
          <ArrowDownLeft size={25} aria-hidden="true" />
          <h2>Start a conversation</h2>
          <p>{account.catalog === 'ready' && !selectedModel
            ? 'ChatGPT returned no models for this connection.'
            : 'Choose a model and send a message.'}</p>
        </div>}
        {turns.map((turn, index) => <article className="turn" key={index}>
          <div className="prompt">{turn.prompt}</div>
          <div className="response">
            <h2>ChatGPT</h2>
            {turn.response && <div className="answer">{turn.response}</div>}
            {turn.status === 'streaming' && !turn.response && <p role="status">Waiting for ChatGPT…</p>}
            {turn.message && <p className="response-status" role="status"><CircleHelp size={15} />{turn.message}</p>}
          </div>
        </article>)}
      </div>
      <form className="composer" onSubmit={(event) => { event.preventDefault(); void send() }}>
        <textarea aria-label="Message" value={draft} maxLength={64_000} placeholder="Message ChatGPT"
          onChange={(event) => setDraft(event.target.value)} />
        {running ? <button className="stop" type="button" disabled={stopping} onClick={() => void stop()}>
          <Square size={14} fill="currentColor" /> {stopping ? 'Stopping…' : 'Stop'}
        </button> : <button className="send" disabled={!canSend} type="submit"><ArrowUp size={18} /> Send</button>}
      </form></> : <div className="empty chat-empty">
        <MessageSquare size={27} aria-hidden="true" />
        <h2>{running ? 'Finishing response…' : 'Connect ChatGPT'}</h2>
        <p>{account?.issue?.message ?? 'Connect your account in Settings to chat alongside the browser.'}</p>
        {running ? <button className="stop" type="button" disabled={stopping} onClick={() => void stop()}>
          <Square size={14} fill="currentColor" /> Stop
        </button> : <button className="secondary" onClick={() => selectSection('settings')}>Open Settings</button>}
      </div>}
    </section>
  return <Workspace api={api} account={account} section={section} selectSection={selectSection}
    settings={<>
      {accountSettings}
      <ProviderSettings api={api.groq} state={groq}
        update={setGroq} locked={running || taskLocked} />
      <ProviderSettings api={api.gemini} state={gemini}
        label="Google Gemini" placeholder="AQ... or AIza..."
        update={setGemini} locked={running || taskLocked} />
      <ProviderSettings api={api.openrouter} state={openrouter}
        label="OpenRouter" placeholder="sk-or-v1-..."
        update={setOpenrouter} locked={running || taskLocked} />
    </>} chat={conversation} taskId={taskActive ? task.id : undefined}
    openAgent={() => { setMode('agent'); selectSection('workspace') }}
    history={<AgentHistoryPanel api={api.agent} />} />
}

createRoot(document.getElementById('root')!).render(<App />)
