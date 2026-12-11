import type {
  ModelProvider, ModelMessage,
} from '../model-provider'

const BASE = 'https://api.groq.com/openai/v1'

const supported = new Map([
  ['openai/gpt-oss-20b', 'GPT-OSS 20B'],
  ['openai/gpt-oss-120b', 'GPT-OSS 120B'],
])

export class ProviderError extends Error {
  constructor(
    public code: string,
    message: string,
    public status?: number,
    public retryAfterMs?: number,
    public provider?: string,
    public model?: string,
    public attemptedFallback = false,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

export function isGroqModel(model: string) {
  return model.startsWith('groq:')
}

export function createGroqProvider(
  getKey: () => string | undefined,
  fetcher: typeof fetch = fetch,
): ModelProvider {
  async function request(
    path: '/models' | '/chat/completions',
    signal: AbortSignal,
    body?: object,
  ) {
    const key = getKey()

    if (!key) {
      throw new ProviderError(
        'invalid_api_key',
        'Connect Groq in Settings.',
      )
    }

    const response = await fetcher(BASE + path, {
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

    if (response.status === 401 ||
        response.status === 403) {
      throw new ProviderError(
        'invalid_api_key',
        'Groq rejected the API credentials.',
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
        'Groq usage limit reached. Orbit will pause this model briefly.',
        429,
        retryAfterMs,
      )
    }

    if (!response.ok) {
      let safeCode = 'provider_error'
      let message = `Groq request failed (${response.status}).`
      if (response.status === 400 || response.status === 422) {
        safeCode = 'unsupported_parameter'
        message = 'Groq rejected request parameters. Orbit will retry with a simpler JSON request.'
      } else if (response.status === 413) {
        safeCode = 'context_limit_exceeded'
        message = 'The provider context exceeded its request limit.'
      } else if (response.status >= 500) {
        safeCode = 'provider_unavailable'
        message = 'Groq is temporarily unavailable.'
      }
      throw new ProviderError(safeCode, message, response.status, undefined, 'groq')
    }

    return response.json()
  }

  return {
    async listModels(signal) {
      const result = await request('/models', signal) as {
        data?: { id: string }[]
      }

      if (!Array.isArray(result.data)) {
        throw new ProviderError(
          'invalid_response',
          'Invalid Groq model catalog.',
        )
      }

      const available = new Set(
        result.data.map(item => item.id)
      )

      return [...supported]
        .filter(([id]) => available.has(id))
        .map(([id, name]) => ({
          slug: `groq:${id}`,
          displayName: `Groq · ${name}`,
        }))
    },

    async stream(model, messages, signal, onDelta) {
      const id = model.replace(/^groq:/, '')

      if (!supported.has(id)) {
        throw new ProviderError(
          'model_not_found',
          'Unsupported Groq model.',
        )
      }

      // Phase 1 permits public browser tasks only.
      // Saved personal memory is not sent to Groq.
      if (messages.some(message =>
        message.content.startsWith('MEMORY_DATA')
      )) {
        throw new ProviderError(
          'private_context',
          'Personal memory is not enabled for Groq.',
        )
      }

      const input = messages.map(message => ({
        role: message.role === 'developer'
          ? 'system'
          : message.role,
        content: message.content,
      }))

      const body = {
        model: id,
        messages: input,
        stream: false,
        reasoning_effort: 'low',
        temperature: 0.1,
        max_completion_tokens: 2048,
        response_format: { type: 'json_object' },
      }
      let result: unknown
      try {
        result = await request('/chat/completions', signal, body)
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'unsupported_parameter') {
          result = await request('/chat/completions', signal, {
            model: id,
            messages: input,
            stream: false,
            temperature: 0.1,
            max_completion_tokens: 2048,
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
          'Groq returned an incomplete decision.',
        )
      }

      onDelta(text)

      return { text }
    },
  }
}

export function createIntelligenceRouter(
  primary: ModelProvider,
  providers: Record<string, ModelProvider>,
): Pick<ModelProvider, 'stream'> {
  return {
    stream(model, messages, signal, onDelta) {
      const separator = model.indexOf(':')

      if (separator > 0) {
        const name = model.slice(0, separator)
        const provider = providers[name]

        if (provider) {
          return provider.stream(model, messages, signal, onDelta)
        }

        // Unknown prefixes must never reach ChatGPT or another paid provider.
        return Promise.reject(new ProviderError(
          'model_not_found',
          `Unknown model provider prefix: ${name}.`,
        ))
      }

      // Legacy ChatGPT model IDs do not contain a provider prefix.
      return primary.stream(model, messages, signal, onDelta)
    },
  }
}
