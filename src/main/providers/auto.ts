import type { ModelProvider } from '../model-provider'
import { ProviderError } from './groq'

export const AUTO_MODEL = 'auto:free'

export interface AutoCandidate {
  slug: string
  priority: number
  provider: Pick<ModelProvider, 'stream'>
}

interface ModelHealth {
  attempts: number
  successes: number
  failures: number
  cooldownUntil: number
}

export function createAutoProvider(
  candidates: () => AutoCandidate[],
  clock: () => number = Date.now,
) {
  const health = new Map<string, ModelHealth>()

  function state(slug: string): ModelHealth {
    let entry = health.get(slug)

    if (!entry) {
      entry = {
        attempts: 0,
        successes: 0,
        failures: 0,
        cooldownUntil: 0,
      }
      health.set(slug, entry)
    }

    return entry
  }

  function eligible() {
    return candidates()
      .filter(item =>
        /^groq:openai\/gpt-oss-(20b|120b)$/.test(item.slug) ||
        /^openrouter:.*:free$/.test(item.slug) ||
        item.slug === 'openrouter:openrouter/free'
      )
      .sort((a, b) => a.priority - b.priority)
  }

  function retryable(error: unknown) {
    if (error instanceof ProviderError) {
      return error.status === 429 ||
        ['rate_limit_exceeded', 'context_limit_exceeded',
          'provider_unavailable', 'unsupported_parameter',
          'invalid_response'].includes(error.code) ||
        (error.status !== undefined && error.status >= 500)
    }

    return error instanceof DOMException &&
      error.name === 'TimeoutError'
  }

  const provider: ModelProvider = {
    async listModels(signal) {
      signal.throwIfAborted()

      return eligible().length ? [{
        slug: AUTO_MODEL,
        displayName: 'Auto — Free (public tasks)',
      }] : []
    },

    async stream(model, messages, signal, onDelta) {
      signal.throwIfAborted()

      if (model !== AUTO_MODEL) {
        throw new ProviderError(
          'model_not_found',
          'Unknown automatic routing mode.',
        )
      }

      if (messages.some(message =>
        message.content.trimStart().startsWith('MEMORY_DATA')
      )) {
        throw new ProviderError(
          'private_context',
          'Auto Free cannot use personal memory.',
        )
      }

      const connected = eligible()

      if (!connected.length) {
        throw new ProviderError(
          'invalid_api_key',
          'Connect Groq or OpenRouter in Settings.',
        )
      }

      const available = connected.filter(item =>
        state(item.slug).cooldownUntil <= clock()
      )

      if (!available.length) {
        const remainingValues = connected.map(item =>
          state(item.slug).cooldownUntil - clock()).filter(value => value > 0)
        const remaining = remainingValues.length
          ? Math.max(1_000, Math.min(...remainingValues))
          : 60_000
        throw new ProviderError(
          'all_models_cooling',
          'All eligible free models are cooling down. Wait before retrying.',
          429,
          remaining,
        )
      }

      let lastError: unknown

      // Bounded to eligible free candidates; never includes paid or ChatGPT.
      for (const candidate of available.slice(0, 5)) {
        signal.throwIfAborted()

        const entry = state(candidate.slug)
        entry.attempts++

        try {
          const result = await candidate.provider.stream(
            candidate.slug,
            messages,
            signal,
            () => {},
          )

          signal.throwIfAborted()

          entry.successes++
          entry.cooldownUntil = 0

          onDelta(result.text)
          return result

        } catch (error) {
          signal.throwIfAborted()

          entry.failures++
          lastError = error

          if (error instanceof ProviderError) {
            error.provider = error.provider ?? 'auto:free'
            error.model = candidate.slug
            error.attemptedFallback = available.indexOf(candidate) > 0
          }

          if (!retryable(error)) throw error

          const limited = error instanceof ProviderError &&
            (
              error.status === 429 ||
              error.code === 'rate_limit_exceeded'
            )

          const retryAfter = error instanceof ProviderError
            ? error.retryAfterMs
            : undefined

          entry.cooldownUntil = clock() +
            (limited
              ? Math.min(Math.max(retryAfter ?? 60_000, 1_000), 5 * 60_000)
              : 15_000)
        }
      }

      throw lastError ?? new ProviderError(
        'rate_limit_exceeded',
        'No free model is currently available.',
        429,
      )
    },
  }

  return {
    ...provider,

    available() {
      const candidates = eligible()
      return candidates.length > 0 && candidates.some(item =>
        state(item.slug).cooldownUntil <= clock())
    },

    stats() {
      return [...health.entries()].map(([model, entry]) => ({
        model,
        ...entry,
      }))
    },
  }
}
