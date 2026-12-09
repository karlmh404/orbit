import { describe, it, expect, vi } from 'vitest'

import {
  searchThenVisitRanked,
} from '../src/main/agent/research-flow'

import {
  parseDecision,
} from '../src/main/agent/protocol'

describe('Combined research orchestration', () => {
  const parse = (input: unknown) =>
    parseDecision(JSON.stringify(input))

  function setup() {
    return {
      signal: new AbortController().signal,
      search: vi.fn(async () => true),
      candidates: vi.fn(() => [
        'https://example.com/a',
        'https://example.com/b',
        'https://example.com/c',
      ]),
      canVisit: vi.fn(() => true),
      visit: vi.fn(async (_url: string) => {}),
    }
  }

  it('accepts a combined search decision', () => {
    const result = parse({
      kind: 'search_ranked',
      query: 'software engineering internship Paris',
    })

    expect(result?.kind).toBe('search_ranked')
  })

  it('rejects empty queries', () => {
    expect(parse({
      kind: 'search_ranked',
      query: '   ',
    })).toBeUndefined()
  })

  it('rejects unexpected arguments', () => {
    expect(parse({
      kind: 'search_ranked',
      query: 'software',
      execute: 'unauthorized',
    })).toBeUndefined()
  })

  it('searches and visits sources in sequence', async () => {
    const options = setup()
    const result = await searchThenVisitRanked(options)

    expect(options.search).toHaveBeenCalledTimes(1)
    expect(options.visit).toHaveBeenCalledTimes(3)

    expect(
      options.search.mock.invocationCallOrder[0]
    ).toBeLessThan(
      options.visit.mock.invocationCallOrder[0]
    )

    expect(result).toEqual({
      searchSucceeded: true,
      attempted: 3,
    })
  })

  it('does not visit sources after a failed search', async () => {
    const options = setup()
    options.search.mockResolvedValue(false)

    const result = await searchThenVisitRanked(options)

    expect(options.candidates).not.toHaveBeenCalled()
    expect(options.visit).not.toHaveBeenCalled()
    expect(result.searchSucceeded).toBe(false)
  })

  it('handles searches without eligible candidates', async () => {
    const options = setup()
    options.candidates.mockReturnValue([])

    const result = await searchThenVisitRanked(options)

    expect(result.attempted).toBe(0)
    expect(result.searchSucceeded).toBe(true)
  })

  it('respects the remaining action budget', async () => {
    const options = setup()

    options.canVisit
      .mockReturnValueOnce(true)
      .mockReturnValue(false)

    const result = await searchThenVisitRanked(options)

    expect(result.attempted).toBe(1)
    expect(options.visit).toHaveBeenCalledTimes(1)
  })

  it('deduplicates and limits sources', async () => {
    const options = setup()

    options.candidates.mockReturnValue([
      'https://example.com/a',
      'https://example.com/a',
      'https://example.com/b',
      'https://example.com/c',
      'https://example.com/d',
    ])

    const result = await searchThenVisitRanked(options)

    expect(result.attempted).toBe(3)
    expect(options.visit).not.toHaveBeenCalledWith(
      'https://example.com/d'
    )
  })

  it('stops collection when cancelled', async () => {
    const options = setup()
    const controller = new AbortController()

    options.signal = controller.signal

    options.visit.mockImplementation(async () => {
      controller.abort()
    })

    await expect(
      searchThenVisitRanked(options)
    ).rejects.toThrow()

    expect(options.visit).toHaveBeenCalledTimes(1)
  })
})
