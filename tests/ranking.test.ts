import { describe, it, expect } from 'vitest'

import {
  canonicalResearchURL,
  rankResearchLinks,
} from '../src/main/agent/ranking'

describe('Deterministic research ranking', () => {
  it('prioritizes relevant pages', () => {
    const result = rankResearchLinks(
      'AI engineer internship Paris',
      [
        {
          url: 'https://example.com/news',
          title: 'Company news',
        },
        {
          url: 'https://example.com/jobs/123',
          title: 'AI Engineer Internship Paris',
        },
      ]
    )

    expect(result[0].url).toContain('/jobs/123')
  })

  it('supports French accents', () => {
    const result = rankResearchLinks(
      'developpement logiciel',
      [{
        url: 'https://example.com/jobs',
        title: 'Développement logiciel',
      }]
    )

    expect(result[0].score).toBeGreaterThan(0)
  })

  it('removes tracking parameters and fragments', () => {
    expect(canonicalResearchURL(
      'https://example.com/job?id=7&utm_source=test#top'
    )).toBe('https://example.com/job?id=7')
  })

  it('preserves meaningful query parameters', () => {
    expect(canonicalResearchURL(
      'https://example.com/job?id=42'
    )).toBe('https://example.com/job?id=42')
  })

  it('deduplicates equivalent URLs', () => {
    const result = rankResearchLinks('software', [
      { url: 'https://example.com/job' },
      { url: 'https://example.com/job?utm_source=x' },
    ])

    expect(result).toHaveLength(1)
  })

  it('keeps the most informative duplicate', () => {
    const result = rankResearchLinks('software', [
      { url: 'https://example.com/job' },
      {
        url: 'https://example.com/job?utm_source=x',
        title: 'Software engineer',
      },
    ])

    expect(result[0].title).toBe('Software engineer')
  })

  it('excludes visited sources', () => {
    const result = rankResearchLinks(
      'software',
      [{ url: 'https://example.com/job?utm_source=x' }],
      ['https://example.com/job']
    )

    expect(result).toHaveLength(0)
  })

  it('rejects unsupported URL schemes', () => {
    const result = rankResearchLinks('test', [
      { url: 'javascript:alert(1)' },
      { url: 'file:///etc/passwd' },
      { url: 'data:text/html,test' },
      { url: 'not-a-url' },
    ])

    expect(result).toHaveLength(0)
  })

  it('rejects embedded credentials', () => {
    expect(canonicalResearchURL(
      'https://user:password@example.com'
    )).toBeUndefined()
  })

  it('limits the number of results', () => {
    const links = Array.from(
      { length: 20 },
      (_, i) => ({
        url: `https://example.com/job/${i}`,
        title: 'Software engineer',
      })
    )

    expect(
      rankResearchLinks('software', links, [], 3)
    ).toHaveLength(3)
  })

  it('preserves original navigation URLs', () => {
    const url = 'https://example.com/job?utm_source=x'

    expect(
      rankResearchLinks('job', [{ url }])[0].url
    ).toBe(url)
  })

  it('supports an empty result limit', () => {
    expect(rankResearchLinks(
      'software',
      [{ url: 'https://example.com/job' }],
      [],
      0
    )).toHaveLength(0)
  })
})
