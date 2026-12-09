import { describe, expect, it, vi } from 'vitest'
import { ChatGPTError } from '@siwc/local'
import type { ChatGPTClient, SessionState } from '@siwc/local'
import { createAccount } from '../src/main/account'
import type { ModelProvider } from '../src/main/model-provider'

const connected: SessionState = { status: 'connected', sharing: true, identity: { email: 'test@example.test' } }
const model = { slug: 'test-model', displayName: 'Test Model' }
const request = { id: 'one', model: model.slug, messages: [{ role: 'user' as const, content: 'Hello' }] }

function fixture(secure = true) {
  let publish: (session: SessionState) => void = () => {}
  const client: ChatGPTClient = {
    subscribe(listener) { publish = listener; return () => {} },
    getSession: vi.fn(async () => { publish(connected); return connected }),
    signIn: vi.fn(async () => { publish(connected); return connected }),
    disconnect: vi.fn(async () => publish({ status: 'disconnected', sharing: false })),
    cancelSignIn: vi.fn(),
    selectProfile: vi.fn(),
    listProfiles: vi.fn(),
    listModels: vi.fn(),
    streamResponse: vi.fn(),
  }
  const provider: ModelProvider = {
    listModels: vi.fn(async () => [model]),
    stream: vi.fn(async (_model, _messages, _signal, delta) => {
      delta('Test ')
      delta('response')
      return { text: 'Test response' }
    }),
  }
  return { client, provider, publish: (session: SessionState) => publish(session),
    account: createAccount(client, provider, () => secure, () => {}) }
}

describe('account and model session', () => {
  it('blocks authentication and discovery without secure credential storage', async () => {
    const { account, client, provider } = fixture(false)
    await account.initialize()
    await account.signIn()
    expect(client.signIn).not.toHaveBeenCalled()
    expect(client.getSession).not.toHaveBeenCalled()
    expect(provider.listModels).not.toHaveBeenCalled()
  })

  it('discovers and streams only models returned by the provider', async () => {
    const { account, provider } = fixture()
    await account.initialize()
    expect(account.snapshot().models).toEqual([model])
    expect(await account.chat({ ...request, model: 'unknown' }, vi.fn())).toMatchObject({ kind: 'failed' })
    expect(provider.stream).not.toHaveBeenCalled()
    const delta = vi.fn()
    expect(await account.chat(request, delta)).toEqual({ kind: 'completed', text: 'Test response' })
    expect(delta.mock.calls).toEqual([['Test '], ['response']])
  })

  it('aborts only the matching request, suppresses late deltas and releases the chat slot', async () => {
    const { account, provider } = fixture()
    vi.mocked(provider.stream).mockImplementationOnce(async (_model, _messages, signal, delta) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      delta('late')
      return { text: 'late' }
    })
    await account.initialize()
    const delta = vi.fn()
    const pending = account.chat(request, delta)
    account.stop('other')
    expect(await account.chat(request, vi.fn())).toMatchObject({ kind: 'failed' })
    account.stop(request.id)
    expect(await pending).toEqual({ kind: 'stopped' })
    expect(delta).not.toHaveBeenCalled()
    expect(await account.chat(request, vi.fn())).toMatchObject({ kind: 'completed' })
  })

  it('clears discovered models when the SDK requires reauthentication', async () => {
    const { account, publish } = fixture()
    await account.initialize()
    publish({ status: 'reauth_required', sharing: false })
    expect(account.snapshot()).toMatchObject({ status: 'reauth_required', models: [] })
    expect(await account.chat(request, vi.fn())).toMatchObject({ kind: 'failed' })
  })

  it('displays a reported ChatGPT usage limit and clears it after successful inference', async () => {
    const { account, provider } = fixture()
    vi.mocked(provider.stream).mockRejectedValueOnce(new ChatGPTError('subscription_sharing_usage_limit_exceeded', 'Limit reached'))
    await account.initialize()
    expect(await account.chat(request, vi.fn())).toMatchObject({ kind: 'failed' })
    expect(account.snapshot().limited).toBe(true)
    await account.chat(request, vi.fn())
    expect(account.snapshot().limited).toBe(false)
  })
})
