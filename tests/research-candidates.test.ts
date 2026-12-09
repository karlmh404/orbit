import { describe, it, expect } from 'vitest'
import { rankSearchCandidates } from '../src/main/agent/research-candidates'
import { parseDecision } from '../src/main/agent/protocol'

const search = 'https://duckduckgo.com/?q=software'

const link = (destination: string, label = 'Software engineer internship') => ({
  destination,
  label,
  interaction: 'link',
})

describe('Native research candidate selection', () => {
  it('accepts ranked source decisions', () => {
    expect(parseDecision(JSON.stringify({
      kind: 'ranked_sources',
    }))?.kind).toBe('ranked_sources')
  })

  it('rejects unexpected arguments', () => {
    expect(parseDecision(JSON.stringify({
      kind: 'ranked_sources',
      url: 'https://example.com',
    }))).toBeUndefined()
  })

  it('prioritizes relevant direct links', () => {
    expect(rankSearchCandidates(
      'software engineer',
      search,
      [
        link('https://example.com/news', 'Company news'),
        link('https://example.com/jobs/software'),
      ],
    )).toEqual(['https://example.com/jobs/software'])
  })

  it('excludes search engine navigation', () => {
    expect(rankSearchCandidates(
      'software', search,
      [link('https://duckduckgo.com/software')],
    )).toEqual([])
  })

  it('excludes previously visited sources', () => {
    const url = 'https://example.com/software'

    expect(rankSearchCandidates(
      'software', search, [link(url)], [url],
    )).toEqual([])
  })

  it('excludes query-bearing links', () => {
    expect(rankSearchCandidates(
      'software', search,
      [link('https://example.com/software?id=123')],
    )).toEqual([])
  })

  it('excludes unsafe schemes and credentials', () => {
    expect(rankSearchCandidates(
      'software', search,
      [
        link('javascript:alert(1)'),
        link('file:///etc/passwd'),
        link('https://user:pass@example.com/software'),
      ],
    )).toEqual([])
  })

  it('excludes disabled and non-link controls', () => {
    expect(rankSearchCandidates(
      'software', search,
      [
        {
          ...link('https://example.com/software'),
          disabled: true,
        },
        {
          ...link('https://example.org/software'),
          interaction: 'button',
        },
      ],
    )).toEqual([])
  })

  it('respects the candidate limit', () => {
    const links = Array.from({ length: 10 }, (_, i) =>
      link(`https://example.com/software/${i}`)
    )

    expect(rankSearchCandidates(
      'software', search, links, [], 3,
    )).toHaveLength(3)
  })

  it('deduplicates direct sources', () => {
    const candidate = link('https://example.com/software')

    expect(rankSearchCandidates(
      'software', search, [candidate, candidate],
    )).toHaveLength(1)
  })
})
