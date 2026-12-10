import type { Model } from './orbit'

export interface GroqState {
  configured: boolean
  busy: boolean
  models: Model[]
  issue?: string
}

export interface GroqAPI {
  state(): Promise<GroqState>
  connect(key: string): Promise<GroqState>
  refresh(): Promise<GroqState>
  disconnect(): Promise<GroqState>
}
