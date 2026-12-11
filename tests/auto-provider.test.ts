import { describe, it, expect, vi } from 'vitest'
import {
  createAutoProvider,
  AUTO_MODEL,
} from '../src/main/providers/auto'
import { ProviderError } from '../src/main/providers/groq'
import type { ModelProvider } from '../src/main/model-provider'

const signal = new AbortController().signal

function mockProvider(text: string): ModelProvider {
  return {
    listModels: vi.fn(async () => []),
    stream: vi.fn(async () => ({ text })),
  }
}

describe('Automatic free provider routing', () => {
  it('prefers the lowest-priority eligible model', async () => {
    const small = mockProvider('small')
    const large = mockProvider('large')

    const router = createAutoProvider(() => [
      {
        slug: 'groq:openai/gpt-oss-120b',
        priority: 1,
        provider: large,
      },
      {
        slug: 'groq:openai/gpt-oss-20b',
        priority: 0,
        provider: small,
      },
    ])

    const result = await router.stream(
      AUTO_MODEL, [], signal, () => {},
    )

    expect(result.text).toBe('small')
    expect(large.stream).not.toHaveBeenCalled()
  })

  it('falls back after a rate limit', async () => {
    const limited: ModelProvider = {
      listModels: async () => [],
      stream: async () => {
        throw new ProviderError(
          'rate_limit_exceeded',
          'Limited',
          429,
        )
      },
    }

    const backup = mockProvider('backup')

    const router = createAutoProvider(() => [
      {
        slug: 'groq:openai/gpt-oss-20b',
        priority: 0,
        provider: limited,
      },
      {
        slug: 'openrouter:openrouter/free',
        priority: 1,
        provider: backup,
      },
    ])

    expect((await router.stream(
      AUTO_MODEL, [], signal, () => {},
    )).text).toBe('backup')

    expect(router.stats()).toHaveLength(2)
  })

  it('skips a model during its cooldown', async () => {
    let now = 1000

    const limited = mockProvider('primary')

    vi.mocked(limited.stream).mockRejectedValueOnce(
      new ProviderError(
        'rate_limit_exceeded', 'Limited', 429,
      )
    )

    const backup = mockProvider('backup')

    const router = createAutoProvider(() => [
      {
        slug: 'groq:openai/gpt-oss-20b',
        priority: 0,
        provider: limited,
      },
      {
        slug: 'openrouter:openrouter/free',
        priority: 1,
        provider: backup,
      },
    ], () => now)

    await router.stream(
      AUTO_MODEL, [], signal, () => {},
    )

    await router.stream(
      AUTO_MODEL, [], signal, () => {},
    )

    expect(limited.stream).toHaveBeenCalledTimes(1)

    now += 60_001

    expect((await router.stream(
      AUTO_MODEL, [], signal, () => {},
    )).text).toBe('primary')
  })

  it('never routes to ChatGPT or paid models', async () => {
    const paid = mockProvider('paid')

    const router = createAutoProvider(() => [
      {
        slug: 'gpt-test',
        priority: 0,
        provider: paid,
      },
      {
        slug: 'openrouter:paid/model',
        priority: 1,
        provider: paid,
      },
    ])

    expect(router.available()).toBe(false)

    await expect(router.stream(
      AUTO_MODEL, [], signal, () => {},
    )).rejects.toThrow()

    expect(paid.stream).not.toHaveBeenCalled()
  })

  it('rejects private memory before inference', async () => {
    const provider = mockProvider('unused')

    const router = createAutoProvider(() => [{
      slug: 'groq:openai/gpt-oss-20b',
      priority: 0,
      provider,
    }])

    await expect(router.stream(
      AUTO_MODEL,
      [{
        role: 'user',
        content: 'MEMORY_DATA private information',
      }],
      signal,
      () => {},
    )).rejects.toMatchObject({
      code: 'private_context',
    })

    expect(provider.stream).not.toHaveBeenCalled()
  })

  it('does not retry non-recoverable failures', async () => {
    const primary = mockProvider('primary')
    const backup = mockProvider('backup')

    vi.mocked(primary.stream).mockRejectedValueOnce(
      new ProviderError(
        'invalid_api_key', 'Invalid credentials', 401,
      )
    )

    const router = createAutoProvider(() => [
      {
        slug: 'groq:openai/gpt-oss-20b',
        priority: 0,
        provider: primary,
      },
      {
        slug: 'openrouter:openrouter/free',
        priority: 1,
        provider: backup,
      },
    ])

    await expect(router.stream(
      AUTO_MODEL, [], signal, () => {},
    )).rejects.toThrow('Invalid credentials')

    expect(backup.stream).not.toHaveBeenCalled()
  })

  it('respects cancellation', async () => {
    const provider = mockProvider('unused')
    const controller = new AbortController()

    const router = createAutoProvider(() => [{
      slug: 'groq:openai/gpt-oss-20b',
      priority: 0,
      provider,
    }])

    controller.abort()

    await expect(router.stream(
      AUTO_MODEL, [], controller.signal, () => {},
    )).rejects.toThrow()

    expect(provider.stream).not.toHaveBeenCalled()
  })

  it('reports all-model cooldown exhaustion without immediate retry', async () => {
    let now = 1000
    const limited = mockProvider('limited')
    vi.mocked(limited.stream).mockRejectedValueOnce(
      new ProviderError('rate_limit_exceeded', 'Limited', 429, 5_000),
    )

    const router = createAutoProvider(() => [{
      slug: 'groq:openai/gpt-oss-20b',
      priority: 0,
      provider: limited,
    }], () => now)

    await expect(router.stream(AUTO_MODEL, [], signal, () => {})).rejects.toMatchObject({
      code: 'rate_limit_exceeded',
    })

    await expect(router.stream(AUTO_MODEL, [], signal, () => {})).rejects.toMatchObject({
      code: 'all_models_cooling',
    })
  })
})
