import { abortable } from './abort'
import type { ModelMessage, ModelProvider } from '../model-provider'
import { parseDecision } from './protocol'
import type { Decision } from './protocol'

const accountCodes = new Set(['sign_in_required', 'invalid_token', 'invalid_api_key', 'invalid_grant',
  'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused',
  'sharing_not_enabled', 'model_not_found'])
const limitCodes = new Set(['subscription_sharing_usage_limit_exceeded', 'rate_limit_exceeded'])

export type ModelTurn =
  | { kind: 'decision'; decision: Decision }
  | { kind: 'invalid' | 'authentication' | 'usage_limit' | 'rate_limit' | 'unavailable' }

export async function requestDecision(provider: Pick<ModelProvider, 'stream'>,
  model: string, context: ModelMessage[], signal: AbortSignal): Promise<ModelTurn> {
  const sizeLimit = new AbortController()
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000), sizeLimit.signal])
  let size = 0
  try {
    const { text } = await abortable(requestSignal, () => provider.stream(model, context, requestSignal, (delta) => {
      size += delta.length
      if (size > 12_000) sizeLimit.abort()
    }))
    signal.throwIfAborted()
    const decision = parseDecision(text)
    return decision ? { kind: 'decision', decision } : { kind: 'invalid' }
  } catch (error) {
    signal.throwIfAborted()
    if (sizeLimit.signal.aborted) return { kind: 'invalid' }
    const details = typeof error === 'object' && error ? error as { code?: string; status?: number } : {}
    if (details.code && accountCodes.has(details.code)) return { kind: 'authentication' }
    if (details.code && limitCodes.has(details.code)) return { kind: 'usage_limit' }
    return { kind: details.status === 429 ? 'rate_limit' : 'unavailable' }
  }
}
