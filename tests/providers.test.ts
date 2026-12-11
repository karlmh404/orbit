import { describe, it, expect, vi } from 'vitest'
import {
  createGroqProvider,
  createIntelligenceRouter,
} from '../src/main/providers/groq'
import type {
  ModelProvider,
} from '../src/main/model-provider'

const signal = new AbortController().signal

describe('Groq provider', () => {
  it('discovers supported models only', async () => {
    const mock: typeof fetch = async () =>
      Response.json({
        data: [
          { id: 'openai/gpt-oss-20b' },
          { id: 'openai/gpt-oss-120b' },
          { id: 'whisper-large-v3' },
        ],
      })

    const provider = createGroqProvider(
      () => 'test-key', mock,
    )

    expect(await provider.listModels(signal))
      .toHaveLength(2)
  })

  it('returns a structured model decision', async () => {
    const mock: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body))

      expect(body.model).toBe('openai/gpt-oss-20b')
      expect(body.reasoning_effort).toBe('low')
      expect(body.response_format.type).toBe('json_object')
      expect(body.messages[0].role).toBe('system')

      return Response.json({
        choices: [{
          message: {
            content: '{"kind":"fail","reason":"unavailable"}',
          },
        }],
      })
    }

    const provider = createGroqProvider(
      () => 'test-key', mock,
    )

    const result = await provider.stream(
      'groq:openai/gpt-oss-20b',
      [{ role: 'developer', content: 'Return JSON.' }],
      signal,
      () => {},
    )

    expect(JSON.parse(result.text).kind).toBe('fail')
  })

  it('handles quota limits without retrying', async () => {
    let calls = 0

    const mock: typeof fetch = async () => {
      calls++
      return new Response('', { status: 429 })
    }

    const provider = createGroqProvider(
      () => 'test-key', mock,
    )

    await expect(provider.listModels(signal))
      .rejects.toMatchObject({
        code: 'rate_limit_exceeded',
      })

    expect(calls).toBe(1)
  })

  it('rejects unauthorized memory context', async () => {
    const mock: typeof fetch = async () => {
      throw new Error('Network must not be accessed')
    }

    const provider = createGroqProvider(
      () => 'test-key', mock,
    )

    await expect(provider.stream(
      'groq:openai/gpt-oss-20b',
      [{ role: 'user', content: 'MEMORY_DATA private data' }],
      signal,
      () => {},
    )).rejects.toMatchObject({
      code: 'private_context',
    })
  })

  it('rejects unsupported models before network access', async () => {
    const mock: typeof fetch = async () => {
      throw new Error('Network must not be accessed')
    }

    const provider = createGroqProvider(
      () => 'test-key', mock,
    )

    await expect(provider.stream(
      'groq:unknown-model',
      [],
      signal,
      () => {},
    )).rejects.toMatchObject({
      code: 'model_not_found',
    })
  })
})

describe('Intelligence router', () => {
  function mockProvider(text: string): ModelProvider {
    return {
      listModels: vi.fn(async () => []),
      stream: vi.fn(async () => ({ text })),
    }
  }

  it('preserves ChatGPT model routing', async () => {
    const chatgpt = mockProvider('ChatGPT')
    const groq = mockProvider('Groq')

    const router = createIntelligenceRouter(
      chatgpt, { groq },
    )

    expect(await router.stream(
      'gpt-test', [], signal, () => {},
    )).toEqual({ text: 'ChatGPT' })

    expect(groq.stream).not.toHaveBeenCalled()
  })

  it('routes explicit Groq selections independently', async () => {
    const chatgpt = mockProvider('ChatGPT')
    const groq = mockProvider('Groq')

    const router = createIntelligenceRouter(
      chatgpt, { groq },
    )

    expect(await router.stream(
      'groq:openai/gpt-oss-20b',
      [], signal, () => {},
    )).toEqual({ text: 'Groq' })

    expect(chatgpt.stream).not.toHaveBeenCalled()
  })

  it('does not silently fall back after failure', async () => {
    const chatgpt = mockProvider('ChatGPT')

    const groq: ModelProvider = {
      listModels: async () => [],
      stream: async () => {
        throw new Error('Rate limited')
      },
    }

    const router = createIntelligenceRouter(
      chatgpt, { groq },
    )

    await expect(router.stream(
      'groq:openai/gpt-oss-20b',
      [], signal, () => {},
    )).rejects.toThrow('Rate limited')

    expect(chatgpt.stream).not.toHaveBeenCalled()
  })

  it('rejects unknown provider prefixes without falling back to ChatGPT', async () => {
    const chatgpt = mockProvider('ChatGPT')
    const router = createIntelligenceRouter(chatgpt, {})

    await expect(router.stream(
      'unknown:private/model', [], signal, () => {},
    )).rejects.toMatchObject({ code: 'model_not_found' })

    expect(chatgpt.stream).not.toHaveBeenCalled()
  })
})
