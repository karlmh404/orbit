import {
  describe,
  expect,
  it,
  afterEach,
} from 'vitest'

import {
  mkdtempSync,
  rmSync,
} from 'node:fs'

import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createProceduralStore,
  procedureOrigin,
  PROCEDURE_TTL,
  MAX_PROCEDURES,
  MAX_CANDIDATES,
  type ProceduralStore,
} from '../src/main/agent/skills/procedural'

const origin = 'https://example.com'

const verified = {
  origin,
  recipe: {
    id: 'navigate-sections',
    first: 'Careers',
    second: 'Internships',
  },
  approved: true,
  completed: 4,
  attempted: 4,
}

const stores = new Set<ProceduralStore>()
const directories: string[] = []

function open(
  file = ':memory:',
  clock: () => number = Date.now,
) {
  const store = createProceduralStore(file, clock)
  stores.add(store)
  return store
}

function close(store: ProceduralStore) {
  store.close()
  stores.delete(store)
}

afterEach(() => {
  for (const store of stores) {
    store.close()
  }

  stores.clear()

  for (const directory of directories.splice(0)) {
    rmSync(directory, {
      recursive: true,
      force: true,
    })
  }
})

describe('Persistent procedural memory', () => {
  it('records an approved verified procedure', () => {
    const store = open()

    const procedure = store.recordVerified(verified)

    expect(procedure?.successes).toBe(1)
    expect(procedure?.failures).toBe(0)
    expect(procedure?.enabled).toBe(true)
    expect(store.list()).toHaveLength(1)
  })

  it('deduplicates equivalent procedures', () => {
    const store = open()

    const first = store.recordVerified(verified)
    const second = store.recordVerified(verified)

    expect(first?.id).toBe(second?.id)
    expect(second?.successes).toBe(2)
    expect(store.list()).toHaveLength(1)
  })

  it('requires repeated success before recommending replay', () => {
    const store = open()

    store.recordVerified(verified)

    expect(store.candidates(origin)).toEqual([])

    store.recordVerified(verified)

    expect(store.candidates(origin)).toHaveLength(1)
  })

  it('requires explicit approval', () => {
    const store = open()

    expect(store.recordVerified({
      ...verified,
      approved: false,
    })).toBeUndefined()

    expect(store.list()).toEqual([])
  })

  it('does not learn partially completed recipes', () => {
    const store = open()

    expect(store.recordVerified({
      ...verified,
      completed: 3,
    })).toBeUndefined()

    expect(store.list()).toEqual([])
  })

  it('rejects unknown or executable recipe content', () => {
    const store = open()

    expect(store.recordVerified({
      ...verified,
      recipe: {
        id: 'submit-application',
        javascript: 'document.forms[0].submit()',
      },
    })).toBeUndefined()

    expect(store.list()).toEqual([])
  })

  it('does not learn transient scroll procedures', () => {
    const store = open()

    expect(store.recordVerified({
      ...verified,
      recipe: {
        id: 'scan-list',
        focus: 'Jobs',
        y: 500,
      },
      completed: 2,
      attempted: 2,
    })).toBeUndefined()
  })

  it('isolates recipes by website origin', () => {
    const store = open()

    store.recordVerified(verified)
    store.recordVerified(verified)

    expect(store.candidates(
      'https://other.example.com'
    )).toEqual([])

    expect(store.candidates(origin))
      .toHaveLength(1)
  })

  it('invalidates a recipe after a failed execution', () => {
    const store = open()

    store.recordVerified(verified)

    const procedure =
      store.recordVerified(verified)!

    const failed =
      store.recordFailure(procedure.id)

    expect(failed?.enabled).toBe(false)
    expect(failed?.failures).toBe(1)
    expect(failed?.confidence)
      .toBeLessThan(procedure.confidence)

    expect(store.candidates(origin)).toEqual([])
  })

  it('allows an approved successful revalidation', () => {
    const store = open()

    store.recordVerified(verified)

    const procedure =
      store.recordVerified(verified)!

    store.recordFailure(procedure.id)

    const recovered =
      store.recordVerified(verified)

    expect(recovered?.enabled).toBe(true)
    expect(recovered?.successes).toBe(3)
    expect(recovered?.failures).toBe(1)

    expect(store.candidates(origin))
      .toHaveLength(1)
  })

  it('expires outdated procedures', () => {
    let now = 100000

    const store = open(':memory:', () => now)

    store.recordVerified(verified)
    store.recordVerified(verified)

    expect(store.candidates(origin))
      .toHaveLength(1)

    now += PROCEDURE_TTL + 1

    expect(store.candidates(origin)).toEqual([])

    // Retain the record for review and deletion.
    expect(store.list()).toHaveLength(1)
  })

  it('rejects unsupported starting addresses', () => {
    for (const url of [
      'http://example.com/',
      'https://example.com/account',
      'https://example.com/?token=private',
      'https://example.com/#private',
      'https://user:password@example.com/',
      'https://127.0.0.1/',
      'https://localhost/',
      'https://router.local/',
      'https://host.internal/',
      'https://example.com:8443/',
      'file:///etc/passwd',
    ]) {
      expect(procedureOrigin(url)).toBeUndefined()
    }

    expect(procedureOrigin(
      'https://example.com/'
    )).toBe(origin)
  })

  it('bounds the number of replay candidates', () => {
    const store = open()

    for (let i = 0; i < 10; i++) {
      const input = {
        ...verified,
        recipe: {
          id: 'find-and-follow',
          label: 'Section ' + i,
        },
        completed: 2,
        attempted: 2,
      }

      store.recordVerified(input)
      store.recordVerified(input)
    }

    expect(store.candidates(origin))
      .toHaveLength(MAX_CANDIDATES)
  })

  it('bounds storage without evicting records', () => {
    const store = open()

    for (let i = 0; i < MAX_PROCEDURES + 1; i++) {
      store.recordVerified({
        ...verified,
        recipe: {
          id: 'find-and-follow',
          label: 'Section ' + i,
        },
        completed: 2,
        attempted: 2,
      })
    }

    expect(store.list()).toHaveLength(MAX_PROCEDURES)
  })

  it('persists procedures across process lifetimes', () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'orbit-procedural-')
    )

    directories.push(directory)

    const filename = join(
      directory,
      'procedures.sqlite'
    )

    const first = open(filename)

    first.recordVerified(verified)

    const saved =
      first.recordVerified(verified)!

    close(first)

    const reopened = open(filename)

    expect(reopened.get(saved.id)?.successes)
      .toBe(2)

    expect(reopened.candidates(origin))
      .toHaveLength(1)
  })

  it('supports deletion and clearing memory', () => {
    const store = open()

    const procedure =
      store.recordVerified(verified)!

    expect(store.remove(procedure.id)).toBe(true)
    expect(store.get(procedure.id)).toBeUndefined()

    store.recordVerified(verified)

    store.clear()

    expect(store.list()).toEqual([])
  })
})
