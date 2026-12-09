import type { AgentEvent, AgentRun, RunStatus } from '../../shared/agent'

const allowed: Record<RunStatus, RunStatus[]> = {
  queued: ['planning', 'cancelled', 'partial', 'failed', 'paused'],
  planning: ['completed', 'observing', 'running', 'recovering', 'paused', 'awaiting_approval', 'cancelled', 'partial', 'failed'],
  running: ['observing', 'planning', 'recovering', 'paused', 'cancelled', 'partial', 'failed'],
  observing: ['planning', 'running', 'recovering', 'completed', 'paused', 'cancelled', 'partial', 'failed'],
  recovering: ['observing', 'planning', 'paused', 'cancelled', 'partial', 'failed'],
  paused: ['observing', 'planning', 'cancelled', 'partial', 'failed'],
  awaiting_approval: ['running', 'observing', 'recovering', 'paused', 'cancelled', 'partial', 'failed'],
  completed: [], partial: [], failed: [], cancelled: [],
}

export function transition(run: AgentRun, to: RunStatus) {
  if (run.status === to) return
  if (!allowed[run.status].includes(to)) throw new Error(`Invalid agent transition from ${run.status} to ${to}`)
  run.status = to
}

export function append(run: AgentRun, event: Omit<AgentEvent, 'id' | 'at'>) {
  const id = (run.events.at(-1)?.id ?? 0) + 1
  run.events.push({ ...event, id, at: Date.now() })
  if (run.events.length > 320) run.events.shift()
}
