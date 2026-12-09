import { ChatGPTError } from '@siwc/local'
import type { ChatGPTClient } from '@siwc/local'
import type { AccountState, ChatRequest, ChatResult, Issue } from '../shared/orbit'
import type { ModelProvider } from './model-provider'

export function issueFrom(error: unknown): Issue {
  if (error instanceof ChatGPTError) return { code: error.code, message: error.message }
  return { code: 'orbit_error', message: 'Orbit could not complete the request. Try again.' }
}

export function createAccount(
  client: ChatGPTClient,
  provider: ModelProvider,
  secureStorage: () => boolean | Promise<boolean>,
  publish: (state: AccountState) => void,
) {
  let state: AccountState = {
    secureStorage: false, status: 'disconnected', sharing: false,
    busy: false, catalog: 'idle', models: [], limited: false,
  }
  let active: { id: string; abort: AbortController } | undefined
  let catalog: AbortController | undefined
  function update(patch: Partial<AccountState>) {
    state = { ...state, ...patch }
    publish(state)
  }
  function report(issue: Issue) {
    update({ issue, limited: state.limited || issue.code === 'subscription_sharing_usage_limit_exceeded' })
  }
  client.subscribe(({ status, sharing, identity, error }) => {
    update({
      status,
      sharing,
      identity: identity?.email ?? identity?.name,
      ...(!sharing ? { models: [], catalog: 'idle' as const, limited: false } : {}),
    })
    if (error) report({ code: error.code, message: error.message })
  })

  async function loadModels() {
    if (!state.sharing || catalog || active) return
    const request = new AbortController()
    catalog = request
    update({ catalog: 'loading', models: [], issue: undefined })
    try {
      const models = await provider.listModels(request.signal)
      if (!request.signal.aborted) update({ catalog: 'ready', models })
    } catch (error) {
      if (!request.signal.aborted) {
        update({ catalog: state.sharing ? 'error' : 'idle' })
        report(issueFrom(error))
      }
    } finally {
      if (catalog === request) catalog = undefined
    }
  }

  async function changeAccount(action: () => Promise<unknown>) {
    if (state.busy || active) return
    catalog?.abort()
    catalog = undefined
    update({ busy: true, issue: undefined, models: [], catalog: 'idle', limited: false })
    try {
      if (!await secureStorage()) {
        update({ secureStorage: false })
        return
      }
      update({ secureStorage: true })
      await action()
    } catch (error) {
      const issue = issueFrom(error)
      if (issue.code !== 'cancelled') report(issue)
    } finally {
      update({ busy: false })
    }
    if (state.sharing) await loadModels()
  }

  return {
    snapshot: () => state,
    chatBusy: () => !!active,
    initialize: () => changeAccount(() => client.getSession()),
    signIn: () => changeAccount(() => client.signIn({ reconsent: state.status === 'connected' })),
    disconnect: () => changeAccount(() => client.disconnect()),
    cancelSignIn: () => client.cancelSignIn(),
    refreshModels: async () => { if (!state.busy) await loadModels() },
    async chat(request: ChatRequest, onDelta: (text: string) => void): Promise<ChatResult> {
      if (state.busy || active || !state.sharing || !state.models.some(({ slug }) => slug === request.model)) {
        return { kind: 'failed', issue: { code: 'chat_unavailable', message: 'Connect an account and choose an available model before sending.' } }
      }
      const abort = new AbortController()
      active = { id: request.id, abort }
      update({ issue: undefined })
      try {
        const { text } = await provider.stream(request.model, request.messages, abort.signal, (delta) => {
          if (!abort.signal.aborted) onDelta(delta)
        })
        if (abort.signal.aborted) return { kind: 'stopped' }
        if (!text.trim()) return { kind: 'failed', issue: { code: 'empty_response', message: 'ChatGPT completed the request without returning text.' } }
        update({ limited: false })
        return { kind: 'completed', text }
      } catch (error) {
        if (abort.signal.aborted) return { kind: 'stopped' }
        const issue = issueFrom(error)
        if (issue.code === 'subscription_sharing_usage_limit_exceeded') report(issue)
        return { kind: 'failed', issue }
      } finally {
        active = undefined
      }
    },
    stop(id: string) {
      if (active?.id === id) active.abort.abort()
    },
    dispose() {
      active?.abort.abort()
      catalog?.abort()
      client.cancelSignIn()
    },
  }
}
