import { ResearchReportPanel, shouldShowResearchReport } from './research-report'
import { useEffect, useState } from 'react'
import { CheckCircle2, CirclePause, ListChecks, Play, Square } from 'lucide-react'
import type { AgentAPI, AgentBudgets, AgentEvent, AgentReply, AgentRun, RunSummary } from '../../shared/agent'
import { defaultBudgets, terminalRun } from '../../shared/agent'
import type { AccountState } from '../../shared/orbit'

const labels: Record<AgentRun['status'], string> = {
  queued: 'Queued', planning: 'Planning', running: 'Running', observing: 'Observing', recovering: 'Recovering',
  paused: 'Paused', awaiting_approval: 'Review required', completed: 'Completed', partial: 'Partial result', failed: 'Failed', cancelled: 'Cancelled',
}

export function useAgent(api: AgentAPI) {
  const [task, setTask] = useState<AgentRun | null>(null)
  useEffect(() => {
    let live = true
    let received = false
    const off = api.onState((next) => { received = true; setTask(next) })
    void api.state().then((next) => { if (live && !received) setTask(next) }).catch(() => {})
    return () => { live = false; off() }
  }, [api])
  return task
}

function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function Metrics({ task }: { task: RunSummary }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (terminalRun(task.status)) return
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [task.id, task.status])
  return <div className="agent-metrics">
    <span>{elapsed(task.durationMs ?? (task.endedAt ?? now) - task.startedAt)} elapsed</span>
    <span>{task.actions}{'budgets' in task ? ` / ${(task as AgentRun).budgets.actions}` : ''} actions</span>
    <span>{task.modelRequests} decisions</span>
    <span>{task.providerAttempts} provider calls</span>
  </div>
}

function Timeline({ events }: { events: AgentEvent[] }) {
  return <details className="agent-details">
    <summary>Execution timeline <span>{events.length}</span></summary>
    <ol className="agent-events">{[...events].reverse().map((event) => <li key={event.id}>
      <time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString()}</time>
      <span>{event.message}{event.code && <small>{event.code.replaceAll('_', ' ')}</small>}</span>
    </li>)}</ol>
  </details>
}

export function AgentPanel({ api, task, account, model, selectModel, chatRunning, settings }: {
  api: AgentAPI; task: AgentRun | null; account?: AccountState; model: string;
  selectModel(model: string): void; chatRunning: boolean; settings(): void
}) {
  const [objective, setObjective] = useState('')
  const [budgets, setBudgets] = useState<AgentBudgets>(defaultBudgets)
  const [hosts, setHosts] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const live = task && !terminalRun(task.status)
  const locked = live && task.status !== 'paused'
  const nativeProcedure =
    /^\s*\[(learn|replay)-procedure\]/i.test(objective)

  const ready =
    !chatRunning &&
    !account?.busy &&
    (
      nativeProcedure ||
      (!!account?.sharing && !!model)
    )

  async function act(operation: () => Promise<AgentReply>) {
    setPending(true)
    setNotice('')
    try {
      const result = await operation()
      if (!result.ok) setNotice(result.message)
    } catch { setNotice('Orbit could not reach the task engine.') }
    finally { setPending(false) }
  }
  function command(action: 'pause' | 'resume' | 'stop') {
    if (task) void act(() => api.command({ id: task.id, action }))
  }
  function review(action: 'approve' | 'deny') {
    const approvalId = task?.approval?.id
    if (task && approvalId) void act(() => api.command({ id: task.id, action, approvalId }))
  }

  return <div className="agent-panel">
    {live && <div className="agent-toolbar">
      <span className="agent-state" role="status">{labels[task.status]}</span>
      <div className="actions">
        {task.status === 'paused'
          ? <button className="secondary" disabled={pending || !ready} onClick={() => command('resume')}><Play size={15} /> Resume</button>
          : <button className="secondary" disabled={pending} onClick={() => command('pause')}><CirclePause size={15} /> Pause</button>}
        <button className="stop" disabled={pending} onClick={() => command('stop')}><Square size={13} fill="currentColor" /> Stop</button>
      </div>
    </div>}
    <div className="agent-feed">
      {notice && <p className="alert" role="alert">{notice}</p>}
      {task && <div className="agent-run">
        {!live && <span className="agent-state">{labels[task.status]}</span>}
        <p className="agent-objective">{task.objective}</p>
        <Metrics task={task} />
        {task.current && <p className="agent-current" role="status">{task.current}</p>}
        {task.pausedReason && <p className="alert">{task.pausedReason}</p>}
        {task.status === 'paused' && !ready && <button className="secondary" onClick={settings}>Open Settings</button>}
        {task.approval && <section className="agent-approval alert" aria-label="Approve external action">
          <h3>Review browser action</h3>
          <p>{task.approval.origin}</p>
          <p>{task.approval.detail}</p>
          <div className="actions">
            <button className="secondary" disabled={pending} onClick={() => review('deny')}>Decline</button>
            <button className="send" disabled={pending} onClick={() => review('approve')}>Approve once</button>
          </div>
        </section>}
        {task.plan.length > 0 && <details className="agent-details">
          <summary>Task plan <span>{task.plan.length}</span></summary>
          <ol>{task.plan.map((step, index) => <li key={index}>{step}</li>)}</ol>
          <h3>Completion criteria</h3>
          <ol>{task.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
        </details>}
        <Timeline events={task.events} />
        {task.result && <section className="agent-result" aria-label="Final result">
          <h3>{task.status === 'completed' && <CheckCircle2 size={17} />} Final result</h3>
          <p>{task.result}</p>
          {
  shouldShowResearchReport(task)
    ? <ResearchReportPanel key={task.id} task={task} />
    : (task.evidence.map(({ criterion, excerpt, source }, index) => <blockquote key={index}>
            <strong>{criterion}</strong><p>{excerpt}</p><small>{source}</small>
          </blockquote>))
}
        </section>}
      </div>}
      {!live && <form className="agent-form" onSubmit={(event) => {
        event.preventDefault()
        if (!ready || !objective.trim()) return
        void act(() => api.start({
          objective,
          model: nativeProcedure ? 'native-procedure' : model,
          budgets, allowedHosts: hosts.split(',').map((host) => host.trim()).filter(Boolean) }))
      }}>
        <h3><ListChecks size={17} /> New browser task</h3>
        <label>Objective
          <textarea aria-label="Task objective" value={objective} required maxLength={8000} rows={4}
            placeholder="Describe the browser task and how to verify the result."
            onChange={(event) => setObjective(event.target.value)} />
        </label>
        {nativeProcedure && <p className="agent-caption">
          Native procedure mode: no AI requests.
          Successful routes are saved locally.
          Use public website navigation labels only.
        </p>}
        <label>Model
          <select aria-label="Agent model" value={model} disabled={nativeProcedure || !account?.models.length || pending}
            onChange={(event) => selectModel(event.target.value)}>
            {!account?.models.length && <option value="">No models available</option>}
            {account?.models.map((item) => <option key={item.slug} value={item.slug}>{item.displayName}</option>)}
          </select>
        </label>
        <details className="agent-details">
          <summary>Task limits and scope</summary>
          <div className="agent-limits">
            {([['actions', 'Actions', 100, 1], ['minutes', 'Minutes', 30, 1],
              ['recoveries', 'Recoveries per step', 5, 0]] as const).map(([field, label, max, min]) =>
              <label key={field}>{label}<input type="number" min={min} max={max} required value={budgets[field]}
                onChange={(event) => setBudgets({ ...budgets, [field]: Number(event.target.value) })} /></label>)}
          </div>
          <label>Allowed hosts
            <input aria-label="Allowed hosts" placeholder="Optional, comma-separated" value={hosts}
              maxLength={1500} onChange={(event) => setHosts(event.target.value)} />
          </label>
        </details>
        <div className="actions">
          <button type="submit" className="send" disabled={!ready || pending || !objective.trim()}><Play size={15} /> Run task</button>
          {!account?.sharing && <button type="button" className="secondary" onClick={settings}>Connect ChatGPT</button>}
        </div>
        {chatRunning && <p>Finish or stop the chat response before starting a task.</p>}
      </form>}
      {locked && task.status === 'running' && <small className="agent-caption">The browser is under agent control.</small>}
    </div>
  </div>
}

export function AgentHistoryPanel({ api }: { api: AgentAPI }) {
  const [history, setHistory] = useState<Awaited<ReturnType<AgentAPI['history']>>>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    void api.history().then((rows) => { if (live) setHistory(rows) }).catch(() => { if (live) setFailed(true) })
    const off = api.onState((run) => {
      if (terminalRun(run.status)) void api.history().then((rows) => { if (live) setHistory(rows) }).catch(() => {})
    })
    return () => { live = false; off() }
  }, [api])
  const finished = history?.filter((run) => terminalRun(run.status)) ?? []
  const count = finished.filter(({ status }) => status === 'completed').length
  return <main className="settings-view">
    <div className="settings-inner">
      <h1>Task history</h1>
      {failed ? <p role="alert">Orbit could not load task history.</p> :
        !history ? <p>Loading task history…</p> :
        !finished.length ? <p>Finished tasks will appear here.</p> :
        <p>{count} of {finished.length} saved runs completed with verified evidence.</p>}
      {finished.map((item) => <section key={item.id} className="settings-card">
        <h2>{labels[item.status]} · {new Date(item.startedAt).toLocaleString()}</h2>
        <p>{item.result}</p>
        <Metrics task={item} />
        <p>{item.verified} verified · {item.failures} errors · {item.recoveries} recovery attempts</p>
        <Timeline events={item.events} />
      </section>)}
    </div>
  </main>
}
