import type { ModelProvider } from '../model-provider'
import { ProviderError } from './groq'

export type CompatibleProvider = 'gemini' | 'openrouter'

const configs = {
  gemini: {
    label: 'Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
  },
  openrouter: {
    label: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
  },
}

const geminiModels = new Set([
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
])

interface CatalogEntry {
  id: string
  name?: string
  pricing?: {
    prompt?: string
    completion?: string
  }
  supported_parameters?: string[]
}

export function eligibleModel(
  kind: CompatibleProvider,
  entry: CatalogEntry,
) {
  if (kind === 'gemini') {
    return geminiModels.has(entry.id)
  }

  return (
    entry.id.endsWith(':free') &&
    entry.pricing?.prompt !== undefined &&
    entry.pricing?.completion !== undefined &&
    Number(entry.pricing.prompt) === 0 &&
    Number(entry.pricing.completion) === 0 &&
    entry.supported_parameters?.includes('response_format')
  ) || entry.id === 'openrouter/free'
}

export function createCompatibleProvider(
  kind: CompatibleProvider,
  getKey: () => string | undefined,
  fetcher: typeof fetch = fetch,
): ModelProvider {
  const config = configs[kind]
  let available = new Set<string>()

  async function request(
    path: '/models' | '/chat/completions',
    signal: AbortSignal,
    body?: object,
  ) {
    const key = getKey()

    if (!key) {
      throw new ProviderError(
        'invalid_api_key',
        `Connect ${config.label} in Settings.`,
      )
    }

    const response = await fetcher(config.base + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(45_000),
      ]),
    })

    if ([401, 403].includes(response.status)) {
      throw new ProviderError(
        'invalid_api_key',
        `${config.label} rejected the credentials.`,
        response.status,
      )
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after')
      const seconds = retryAfter ? Number(retryAfter) : Number.NaN
      const retryAfterMs = Number.isFinite(seconds) && seconds >= 0
        ? seconds * 1000
        : undefined
      throw new ProviderError(
        'rate_limit_exceeded',
        `${config.label} usage limit reached. Orbit will pause this model briefly.`,
        429,
        retryAfterMs,
      )
    }

    if (!response.ok) {
      let safeCode = 'provider_error'
      let message = `${config.label} request failed (${response.status}).`
      if (response.status === 400 || response.status === 422) {
        safeCode = 'unsupported_parameter'
        message = `${config.label} rejected request parameters. Orbit will retry with a simpler JSON request.`
      } else if (response.status === 413) {
        safeCode = 'context_limit_exceeded'
        message = 'The provider context exceeded its request limit.'
      } else if (response.status >= 500) {
        safeCode = 'provider_unavailable'
        message = `${config.label} is temporarily unavailable.`
      }
      throw new ProviderError(safeCode, message, response.status, undefined, kind)
    }

    return response.json()
  }

  return {
    async listModels(signal) {
      const result = await request('/models', signal) as {
        data?: CatalogEntry[]
      }

      if (!Array.isArray(result.data)) {
        throw new ProviderError(
          'invalid_response',
          'Invalid provider model catalog.',
        )
      }

      const models = result.data
        .filter(item => typeof item.id === 'string')
        .filter(item => eligibleModel(kind, item))

      available = new Set(models.map(item => item.id))

      return models.map(item => ({
        slug: `${kind}:${item.id}`,
        displayName: `${config.label} · ${item.name ?? item.id}`,
      }))
    },

    async stream(model, messages, signal, onDelta) {
      if (!model.startsWith(`${kind}:`)) {
        throw new ProviderError(
          'model_not_found',
          'Incorrect provider selection.',
        )
      }

      const id = model.slice(kind.length + 1)

      if (!available.has(id)) {
        await this.listModels(signal)
      }

      if (!available.has(id)) {
        throw new ProviderError(
          'model_not_found',
          'This model is not enabled in the free-first catalog.',
        )
      }

      if (messages.some(message =>
        message.content.startsWith('MEMORY_DATA')
      )) {
        throw new ProviderError(
          'private_context',
          'Personal memory is not enabled for this provider.',
        )
      }

      const body = {
        model: id,
        messages: messages.map(message => ({
          role: message.role === 'developer'
            ? 'system'
            : message.role,
          content: message.content,
        })),
        stream: false,
        max_tokens: 4096,
        response_format: {
          type: 'json_object',
        },
        ...(kind === 'gemini' ? {
          reasoning_effort: 'low',
        } : {
          provider: {
            require_parameters: true,
            max_price: {
              prompt: 0,
              completion: 0,
            },
          },
        }),
      }

      let result: unknown
      try {
        result = await request('/chat/completions', signal, body)
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'unsupported_parameter') {
          result = await request('/chat/completions', signal, {
            model: id,
            messages: body.messages,
            stream: false,
            max_tokens: 4096,
          })
        } else {
          throw error
        }
      }
      const parsed = result as {
        choices?: {
          message?: { content?: string }
          finish_reason?: string
        }[]
      }

      signal.throwIfAborted()

      const choice = parsed.choices?.[0]
      const text = choice?.message?.content

      if (choice?.finish_reason === 'length' ||
          typeof text !== 'string' ||
          !text.trim() ||
          text.length > 12_000) {
        throw new ProviderError(
          'invalid_response',
          'Incomplete provider decision.',
        )
      }

      onDelta(text)
      return { text }
    },
  }
}
