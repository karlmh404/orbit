import {
  mkdirSync, chmodSync, readFileSync,
  writeFileSync, renameSync, rmSync, existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { GroqState } from '../../shared/providers'
import type { credentialEncryption } from '../credentials'
import {
  createGroqProvider, ProviderError,
} from './groq'

type Encryption = ReturnType<typeof credentialEncryption>

interface AccountConfig {
  id: string
  label: string
  createProvider: typeof createGroqProvider
}

export function createGroqAccount(
  root: string,
  encryption: Encryption,
  config: AccountConfig = {
    id: 'groq',
    label: 'Groq',
    createProvider: createGroqProvider,
  },
) {
  const directory = join(root, 'providers')
  const filename = join(directory, `${config.id}.enc`)

  let key: string | undefined

  let state: GroqState = {
    configured: false,
    busy: false,
    models: [],
  }

  const provider = config.createProvider(() => key)

  const snapshot = () => structuredClone(state)

  function message(error: unknown) {
    return error instanceof ProviderError
      ? error.message
      : `Could not connect to ${config.label}. Check the key, network and system keyring.`
  }

  async function refresh() {
    if (state.busy || !key) return snapshot()

    state = { ...state, busy: true, issue: undefined }

    try {
      const models = await provider.listModels(
        AbortSignal.timeout(20_000),
      )

      state = {
        configured: true,
        busy: false,
        models,
        issue: models.length
          ? undefined
          : `No supported ${config.label} models are available.`,
      }
    } catch (error) {
      state = {
        ...state,
        busy: false,
        models: [],
        issue: message(error),
      }
    }

    return snapshot()
  }

  async function initialize() {
    if (!existsSync(filename)) return snapshot()

    try {
      if (!await encryption.isAvailable()) {
        throw new Error('Secure storage unavailable')
      }

      key = await encryption.decrypt(
        readFileSync(filename),
      )

      state.configured = true

      return await refresh()
    } catch {
      key = undefined

      state = {
        configured: true,
        busy: false,
        models: [],
        issue: `Unlock the system keyring to access ${config.label}.`,
      }

      return snapshot()
    }
  }

  async function connect(raw: unknown) {
    if (state.busy) return snapshot()

    if (typeof raw !== 'string' ||
        !(config.id === 'gemini'
          ? /^[A-Za-z0-9_.-]{20,512}$/
          : /^[A-Za-z0-9_-]{20,512}$/
        ).test(raw.trim())) {
      return {
        ...snapshot(),
        issue: `Enter a valid ${config.label} API key.`,
      }
    }

    const candidate = raw.trim()
    state = { ...state, busy: true, issue: undefined }

    let temporary: string | undefined

    try {
      if (!await encryption.isAvailable()) {
        throw new Error('Secure storage unavailable')
      }

      const models = await config.createProvider(
        () => candidate,
      ).listModels(AbortSignal.timeout(20_000))

      if (!models.length) {
        throw new ProviderError(
          'model_not_found',
          `No supported ${config.label} models are available.`,
        )
      }

      const encrypted = await encryption.encrypt(candidate)

      mkdirSync(directory, {
        recursive: true,
        mode: 0o700,
      })

      chmodSync(directory, 0o700)

      temporary = join(directory, randomUUID() + '.tmp')

      writeFileSync(temporary, encrypted, {
        mode: 0o600,
        flag: 'wx',
      })

      renameSync(temporary, filename)
      temporary = undefined

      key = candidate

      state = {
        configured: true,
        busy: false,
        models,
      }
    } catch (error) {
      state = {
        ...state,
        busy: false,
        issue: message(error),
      }
    } finally {
      if (temporary) rmSync(temporary, { force: true })
    }

    return snapshot()
  }

  function disconnect() {
    if (state.busy) return snapshot()

    try {
      rmSync(filename, { force: true })

      key = undefined

      state = {
        configured: false,
        busy: false,
        models: [],
      }
    } catch {
      state.issue = 'Could not remove the saved key.'
    }

    return snapshot()
  }

  return {
    provider,
    snapshot,
    initialize,
    connect,
    refresh,
    disconnect,
    available(model: string) {
      return !!key &&
        !state.busy &&
        state.models.some(item => item.slug === model)
    },
  }
}
