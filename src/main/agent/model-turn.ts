import { abortable } from './abort'
import type { ModelMessage, ModelProvider } from '../model-provider'
import { parseDecision } from './protocol'
import type { Decision } from './protocol'

const accountCodes = new Set(['sign_in_required', 'invalid_token', 'invalid_api_key', 'invalid_grant',
  'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused',
  'sharing_not_enabled', 'model_not_found'])
const limitCodes = new Set(['subscription_sharing_usage_limit_exceeded', 'rate_limit_exceeded'])

export type ModelTurn =
  | { kind: 'decision'; decision: Decision; providerAttempts?: number; corrected?: boolean }
  | {
      kind: 'invalid' | 'authentication' | 'usage_limit' | 'rate_limit' |
        'cooldown' | 'context_limit' | 'unavailable'
      providerAttempts?: number
      diagnostic?: {
        provider?: string
        model?: string
        status?: number
        code?: string
        durationMs: number
        cooldownRemainingMs?: number
        attemptedFallback: boolean
        contextSize: number
      }
    }

export async function requestDecision(provider: Pick<ModelProvider, 'stream'>,
  model: string, context: ModelMessage[], signal: AbortSignal): Promise<ModelTurn> {
  const sizeLimit = new AbortController()
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000), sizeLimit.signal])
  let size = 0
  const contextSize = context.reduce((total, message) => total + message.content.length, 0)
  const started = Date.now()
  try {
    const { text } = await abortable(requestSignal, () => provider.stream(model, context, requestSignal, (delta) => {
      size += delta.length
      if (size > 12_000) sizeLimit.abort()
    }))
    signal.throwIfAborted()
    const decision = parseDecision(text)
    if (decision) return { kind: 'decision', decision, providerAttempts: 1 }

    const correction = [...context, {
      role: 'developer' as const,
      content: 'Return exactly one strict JSON decision matching the phase schema. No prose or Markdown fence.',
    }]
    const corrected = await abortable(requestSignal, () => provider.stream(model, correction, requestSignal, (delta) => {
      size += delta.length
      if (size > 12_000) sizeLimit.abort()
    }))
    const correctedDecision = parseDecision(corrected.text)
    if (correctedDecision) return { kind: 'decision', decision: correctedDecision, providerAttempts: 2, corrected: true }
    return { kind: 'invalid', providerAttempts: 2, diagnostic: {
      provider: model.includes(':') ? model.slice(0, model.indexOf(':')) : 'configured provider',
      model,
      code: 'invalid_structured_response',
      durationMs: Date.now() - started,
      attemptedFallback: false,
      contextSize,
    } }
  } catch (error) {
    signal.throwIfAborted()
    if (sizeLimit.signal.aborted) return { kind: 'invalid', providerAttempts: 1, diagnostic: {
      provider: model.includes(':') ? model.slice(0, model.indexOf(':')) : 'configured provider',
      model, code: 'response_too_large', durationMs: Date.now() - started,
      attemptedFallback: false, contextSize,
    } }
    const details = typeof error === 'object' && error ? error as {
      code?: string; status?: number; retryAfterMs?: number;
      provider?: string; model?: string; attemptedFallback?: boolean
    } : {}
    const diagnostic = {
      provider: details.provider ?? (model.includes(':') ? model.slice(0, model.indexOf(':')) : 'configured provider'),
      model: details.model ?? model,
      status: details.status,
      code: details.code,
      durationMs: Date.now() - started,
      cooldownRemainingMs: details.retryAfterMs,
      attemptedFallback: !!details.attemptedFallback,
      contextSize,
    }
    if (details.code && accountCodes.has(details.code)) return { kind: 'authentication', providerAttempts: 1, diagnostic }
    if (details.code === 'all_models_cooling') return { kind: 'cooldown', providerAttempts: 1, diagnostic }
    if (details.code === 'context_limit_exceeded') return { kind: 'context_limit', providerAttempts: 1, diagnostic }
    if (details.code && limitCodes.has(details.code)) return { kind: 'usage_limit', providerAttempts: 1, diagnostic }
    return { kind: details.status === 429 ? 'rate_limit' : 'unavailable', providerAttempts: 1, diagnostic }
  }
}
