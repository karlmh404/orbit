import { describe, expect, it, vi } from 'vitest'

import {
  parseProcedureTask,
  runProcedureTask,
  isProcedureDestination,
} from '../src/main/agent/skills/procedure-task'

import {
  createProceduralStore,
} from '../src/main/agent/skills/procedural'

const origin = 'https://example.com'

const learn = parseProcedureTask(
  '[learn-procedure] https://example.com/ | Careers | Internships'
)!

const replay = parseProcedureTask(
  '[replay-procedure] https://example.com/'
)!

const signal = new AbortController().signal

function environment() {
  return {
    remaining: () => 50,

    open: vi.fn(async () => 1),

    batch: vi.fn(async () => ({
      completed: 4,
      attempted: 4,
      reason: 'All browsing steps were verified.',
    })),

    verify: vi.fn(async () =>
      origin + '/internships'
    ),
  }
}

describe('Native procedural execution', () => {
  it('does not intercept ordinary objectives', () => {
    expect(parseProcedureTask(
      'Find internships in Paris'
    )).toBeUndefined()
  })

  it('parses explicit learning parameters', () => {
    expect(learn).toEqual({
      mode: 'learn',
      origin,
      recipe: {
        id: 'navigate-sections',
        first: 'Careers',
        second: 'Internships',
      },
    })
  })

  it('parses explicit replay parameters', () => {
    expect(replay).toEqual({
      mode: 'replay',
      origin,
    })
  })

  it('rejects missing labels for learning', () => {
    expect(() => parseProcedureTask(
      '[learn-procedure] https://example.com/'
    )).toThrow()
  })

  it('rejects private or unsupported starting URLs', () => {
    for (const address of [
      'http://example.com/',
      'https://localhost/',
      'https://example.com/?token=private',
      'https://example.com/account',
    ]) {
      expect(() => parseProcedureTask(
        '[learn-procedure] ' + address + ' | Jobs'
      )).toThrow()
    }
  })

  it('rejects executable or sensitive labels', () => {
    for (const label of [
      '<script>',
      'Delete',
      'someone@example.com',
      'Checkout',
      'Password',
    ]) {
      expect(() => parseProcedureTask(
        '[learn-procedure] https://example.com/ | ' +
          label
      )).toThrow()
    }
  })

  it('restricts procedural destinations', () => {
    expect(isProcedureDestination(
      origin, origin + '/internships'
    )).toBe(true)

    for (const address of [
      'https://other.example.com/jobs',
      origin + '/logout',
      origin + '/account',
      origin + '/checkout',
      origin + '/jobs?token=private',
      origin + '/jobs#private',
    ]) {
      expect(isProcedureDestination(
        origin, address
      )).toBe(false)
    }
  })

  it('learns only after full execution and verification', async () => {
    const store = createProceduralStore(':memory:')

    try {
      const env = environment()

      const result = await runProcedureTask(
        learn, store, env, signal,
      )

      expect(result.ok).toBe(true)

      expect(store.list()[0]?.successes).toBe(1)

      expect(env.open).toHaveBeenCalledWith(
        origin + '/'
      )

      expect(env.batch).toHaveBeenCalledTimes(1)
      expect(env.verify).toHaveBeenCalledTimes(1)

    } finally {
      store.close()
    }
  })

  it('requires two successful executions before replay', async () => {
    const store = createProceduralStore(':memory:')

    try {
      await runProcedureTask(
        learn, store, environment(), signal,
      )

      const blocked = environment()

      expect((await runProcedureTask(
        replay, store, blocked, signal,
      )).ok).toBe(false)

      expect(blocked.open).not.toHaveBeenCalled()

      await runProcedureTask(
        learn, store, environment(), signal,
      )

      expect((await runProcedureTask(
        replay, store, environment(), signal,
      )).ok).toBe(true)

      expect(store.list()[0]?.successes).toBe(3)

    } finally {
      store.close()
    }
  })

  it('does not save partial execution', async () => {
    const store = createProceduralStore(':memory:')

    try {
      const env = environment()

      env.batch.mockResolvedValue({
        completed: 2,
        attempted: 3,
        reason: 'A browser operation failed.',
      })

      expect((await runProcedureTask(
        learn, store, env, signal,
      )).ok).toBe(false)

      expect(store.list()).toEqual([])
      expect(env.verify).not.toHaveBeenCalled()

    } finally {
      store.close()
    }
  })

  it('does not learn when final verification fails', async () => {
    const store = createProceduralStore(':memory:')

    try {
      const env = environment()

      const result = await runProcedureTask(
        learn,
        store,
        {
          ...env,
          verify: async () => undefined,
        },
        signal,
      )

      expect(result.ok).toBe(false)
      expect(store.list()).toEqual([])

    } finally {
      store.close()
    }
  })

  it('invalidates a changed navigation recipe', async () => {
    const store = createProceduralStore(':memory:')

    try {
      await runProcedureTask(
        learn, store, environment(), signal,
      )

      await runProcedureTask(
        learn, store, environment(), signal,
      )

      const env = environment()

      env.batch.mockResolvedValue({
        completed: 1,
        attempted: 1,
        reason: 'The requested link is missing or ambiguous.',
      })

      expect((await runProcedureTask(
        replay, store, env, signal,
      )).ok).toBe(false)

      expect(store.list()[0]?.enabled).toBe(false)
      expect(store.candidates(origin)).toEqual([])

    } finally {
      store.close()
    }
  })

  it('does not start without sufficient budget', async () => {
    const store = createProceduralStore(':memory:')

    try {
      const env = environment()

      expect((await runProcedureTask(
        learn,
        store,
        {
          ...env,
          remaining: () => 2,
        },
        signal,
      )).ok).toBe(false)

      expect(env.open).not.toHaveBeenCalled()

    } finally {
      store.close()
    }
  })

  it('honors cancellation before navigation', async () => {
    const store = createProceduralStore(':memory:')

    try {
      const controller = new AbortController()
      controller.abort()

      const env = environment()

      await expect(runProcedureTask(
        learn,
        store,
        env,
        controller.signal,
      )).rejects.toThrow()

      expect(env.open).not.toHaveBeenCalled()
      expect(store.list()).toEqual([])

    } finally {
      store.close()
    }
  })
})
