import { describe, it, expect } from 'vitest'
import {
  eligibleModel,
  createCompatibleProvider,
} from '../src/main/providers/compatible'

const signal = new AbortController().signal

describe('Compatible AI providers', () => {
  it('rejects paid models', () => {
    expect(eligibleModel('openrouter', {
      id: 'example/model',
      pricing: {
        prompt: '0.01',
        completion: '0.02',
      },
    })).toBeFalsy()
  })

  it('accepts eligible free models', () => {
    expect(eligibleModel('openrouter', {
      id: 'example/model:free',
      pricing: {
        prompt: '0',
        completion: '0',
      },
      supported_parameters: ['response_format'],
    })).toBeTruthy()
  })

  it('rejects incorrectly labelled free models', () => {
    expect(eligibleModel('openrouter', {
      id: 'example/model:free',
      pricing: {
        prompt: '0.01',
        completion: '0',
      },
      supported_parameters: ['response_format'],
    })).toBeFalsy()
  })

  it('rejects unknown Gemini models', () => {
    expect(eligibleModel('gemini', {
      id: 'unknown-model',
    })).toBe(false)
  })

  it('discovers eligible Gemini models', async () => {
    const mock: typeof fetch = async url => {
      expect(String(url)).toContain(
        'generativelanguage.googleapis.com'
      )

      return Response.json({
        data: [
          { id: 'gemini-3.5-flash-lite' },
          { id: 'unknown-model' },
        ],
      })
    }

    const provider = createCompatibleProvider(
      'gemini', () => 'test-key', mock,
    )

    expect(await provider.listModels(signal))
      .toHaveLength(1)
  })

  it('enforces OpenRouter price restrictions', async () => {
    const mock: typeof fetch = async (url, init) => {
      if (String(url).endsWith('/models')) {
        return Response.json({
          data: [{ id: 'openrouter/free' }],
        })
      }

      const body = JSON.parse(String(init?.body))

      expect(body.provider.max_price.prompt).toBe(0)
      expect(body.provider.max_price.completion).toBe(0)
      expect(body.response_format.type).toBe('json_object')

      return Response.json({
        choices: [{
          message: {
            content: '{"kind":"fail","reason":"unavailable"}',
          },
        }],
      })
    }

    const provider = createCompatibleProvider(
      'openrouter', () => 'test-key', mock,
    )

    await provider.listModels(signal)

    const result = await provider.stream(
      'openrouter:openrouter/free',
      [{ role: 'user', content: 'Return JSON.' }],
      signal,
      () => {},
    )

    expect(JSON.parse(result.text).kind).toBe('fail')
  })

  it('handles quota limits', async () => {
    const mock: typeof fetch = async () =>
      new Response('', { status: 429 })

    const provider = createCompatibleProvider(
      'gemini', () => 'test-key', mock,
    )

    await expect(provider.listModels(signal))
      .rejects.toMatchObject({
        code: 'rate_limit_exceeded',
      })
  })
})
