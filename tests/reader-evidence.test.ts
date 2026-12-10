import { describe, expect, it } from 'vitest'

import {
  readerObservation,
} from '../src/main/agent/deep-research/evidence'

import {
  extractPublicDocument,
} from '../src/main/agent/deep-research/extract'

import {
  recordFindings,
} from '../src/main/agent/research'

import type { AgentRun } from '../src/shared/agent'

const url = 'https://example.com/research'

const first =
  'The research internship is located in Paris ' +
  'and requires experience with Python programming.'

const second =
  'The successful candidate will contribute to ' +
  'machine learning research over six months.'

function fixture() {
  const document = extractPublicDocument(
    '<title>Research opportunity</title><main>' +
    '<p>' + first + '</p>' +
    '<p>' + second + '</p></main>',
    url,
    'Python internship',
  )

  if (!document) {
    throw new Error('Fixture extraction failed')
  }

  return document
}

function run() {
  return {
    criteria: ['Internship requirements'],
    evidence: [],
    verified: 0,
  } as unknown as AgentRun
}

describe('Hybrid reader evidence', () => {
  it('creates evidence without browser references', () => {
    const record = readerObservation(fixture(), 1)

    expect(record?.id).toBe(1)
    expect(record?.version).toBe(-1)
    expect(record?.page.elements).toEqual([])
    expect(record?.page.url).toBe(url)
    expect(record?.readerPassages).toContain(first)
  })

  it('accepts genuine source excerpts', () => {
    const record = readerObservation(fixture(), 1)!
    const state = run()

    expect(recordFindings(state, record, [{
      criterion: 1,
      excerpt: first,
    }])).toBe(1)

    expect(state.evidence[0]?.source).toBe(url)
    expect(state.verified).toBe(1)
  })

  it('rejects invented evidence', () => {
    const record = readerObservation(fixture(), 1)!
    const state = run()

    expect(recordFindings(state, record, [{
      criterion: 1,
      excerpt: 'The salary is 8000 euros per month.',
    }])).toBe(0)
  })

  it('rejects quotations spanning separate passages', () => {
    const record = readerObservation(fixture(), 1)!
    const state = run()

    expect(record.page.text).toContain(
      first + ' ' + second
    )

    expect(recordFindings(state, record, [{
      criterion: 1,
      excerpt: first + ' ' + second,
    }])).toBe(0)
  })

  it('does not turn a challenge page into evidence', () => {
    expect(readerObservation({
      ...fixture(),
      title: 'Verify you are human',
    }, 1)).toBeUndefined()
  })

  it('does not accept search-result pages as evidence', () => {
    expect(readerObservation({
      ...fixture(),
      url: 'https://www.google.com/search?q=jobs',
    }, 1)).toBeUndefined()
  })

  it('rejects inadequate reader content', () => {
    expect(readerObservation({
      ...fixture(),
      passages: [],
    }, 1)).toBeUndefined()
  })
})
