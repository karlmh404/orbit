import type { ChatGPTClient } from '@siwc/local'
import type { Message, Model } from '../shared/orbit'

export interface ModelProvider {
  listModels(signal: AbortSignal): Promise<Model[]>
  stream(model: string, messages: Message[], signal: AbortSignal, onDelta: (text: string) => void): Promise<{ text: string }>
}

export function chatGPTProvider(client: ChatGPTClient): ModelProvider {
  return {
    listModels: (signal) => client.listModels({ signal }),
    stream: (model, input, signal, onDelta) => client.streamResponse({ model, input, signal, onDelta }),
  }
}
