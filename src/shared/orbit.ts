import type { SchedulerAPI } from './scheduler'
import type { ApplicationsAPI } from './applications'
import type { MemoryAPI } from './memory'
import type { AgentAPI } from './agent'
import type { BrowserAPI } from './browser'

export interface Model {
  slug: string
  displayName: string
}

export interface Message {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  id: string
  model: string
  messages: Message[]
}

export interface Issue {
  code: string
  message: string
}

export interface AccountState {
  secureStorage: boolean
  status: 'disconnected' | 'connecting' | 'connected' | 'reauth_required'
  sharing: boolean
  identity?: string
  busy: boolean
  catalog: 'idle' | 'loading' | 'ready' | 'error'
  models: Model[]
  limited: boolean
  issue?: Issue
}

export type ChatResult =
  | { kind: 'completed'; text: string }
  | { kind: 'stopped' }
  | { kind: 'failed'; issue: Issue }

import type { GroqAPI } from './providers'

export interface OrbitAPI {
  groq: GroqAPI
  gemini: GroqAPI
  openrouter: GroqAPI
  browser: BrowserAPI
  agent: AgentAPI
  memory: MemoryAPI
  applications: ApplicationsAPI
  scheduler: SchedulerAPI
  state(): Promise<AccountState>
  signIn(): Promise<void>
  cancelSignIn(): Promise<void>
  disconnect(): Promise<void>
  refreshModels(): Promise<void>
  manageUsage(): Promise<boolean>
  chat(request: ChatRequest): Promise<ChatResult>
  stop(id: string): Promise<void>
  onState(listener: (state: AccountState) => void): () => void
  onDelta(listener: (delta: { id: string; text: string }) => void): () => void
}
