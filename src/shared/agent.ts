export type RunStatus = 'queued' | 'planning' | 'running' | 'observing' | 'recovering' | 'paused' |
  'awaiting_approval' | 'completed' | 'partial' | 'failed' | 'cancelled'
export const terminalRun = (status: RunStatus) => ['completed', 'partial', 'failed', 'cancelled'].includes(status)
export type AgentRisk = 'read_only' | 'reversible' | 'sensitive' | 'submission' | 'irreversible'

export interface AgentBudgets { actions: number; minutes: number; recoveries: number }
export const defaultBudgets: AgentBudgets = { actions: 50, minutes: 15, recoveries: 3 }

export interface AgentStart {
  objective: string
  model: string
  budgets?: AgentBudgets
  allowedHosts?: string[]
}

export interface AgentEvent {
  id: number
  at: number
  kind: 'state' | 'tool' | 'observation' | 'error' | 'approval' | 'verification'
  message: string
  tool?: string
  code?: string
}

export interface RunSummary {
  id: string
  status: RunStatus
  startedAt: number
  endedAt?: number
  durationMs?: number
  actions: number
  modelRequests: number
  providerAttempts?: number
  contextSize?: number
  failures: number
  recoveries: number
  result?: string
  verified: number
}

export interface AgentRun extends RunSummary {
  objective: string
  model: string
  budgets: AgentBudgets
  allowedHosts?: string[]
  plan: string[]
  criteria: string[]
  current?: string
  events: AgentEvent[]
  evidence: { criterion: string; excerpt: string; source: string }[]
  approval?: { id: string; risk: AgentRisk; detail: string; origin: string }
  pausedReason?: string
}

export interface AgentHistory extends RunSummary { events: AgentEvent[] }

export type AgentReply = { ok: true; id?: string } | { ok: false; message: string }

export interface AgentAPI {
  state(): Promise<AgentRun | null>
  history(): Promise<AgentHistory[]>
  start(input: AgentStart): Promise<AgentReply>
  command(input: { id: string; action: 'pause' | 'resume' | 'stop' } |
    { id: string; action: 'approve' | 'deny'; approvalId: string }): Promise<AgentReply>
  onState(listener: (run: AgentRun) => void): () => void
}
