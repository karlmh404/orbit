import { describe, it, expect } from 'vitest'
import { parseDecision } from '../src/main/agent/protocol'

describe('Combined research decisions', () => {
  const review = {
    observation: 1,
    relevance: 'relevant',
    findings: [{
      criterion: 1,
      excerpt: 'Software engineering internship',
    }],
  }

  const parse = (input: unknown) =>
    parseDecision(JSON.stringify(input))

  it('accepts three source reviews in one decision', () => {
    const decision = parse({
      kind: 'reviews',
      reviews: [
        review,
        { ...review, observation: 2 },
        { ...review, observation: 3 },
      ],
    })

    expect(decision?.kind).toBe('reviews')

    if (decision?.kind === 'reviews') {
      expect(decision.reviews).toHaveLength(3)
    }
  })

  it('rejects empty batches', () => {
    expect(parse({
      kind: 'reviews',
      reviews: [],
    })).toBeUndefined()
  })

  it('rejects more than three reviews', () => {
    expect(parse({
      kind: 'reviews',
      reviews: Array.from(
        { length: 4 },
        (_, i) => ({ ...review, observation: i + 1 })
      ),
    })).toBeUndefined()
  })

  it('rejects invalid observation identifiers', () => {
    expect(parse({
      kind: 'reviews',
      reviews: [{ ...review, observation: 0 }],
    })).toBeUndefined()
  })

  it('rejects invalid criterion identifiers', () => {
    expect(parse({
      kind: 'reviews',
      reviews: [{
        ...review,
        findings: [{
          criterion: 99,
          excerpt: 'Invalid criterion',
        }],
      }],
    })).toBeUndefined()
  })

  it('rejects unauthorized extra arguments', () => {
    expect(parse({
      kind: 'reviews',
      reviews: [{
        ...review,
        execute: 'unauthorized',
      }],
    })).toBeUndefined()
  })

  it('preserves individual review compatibility', () => {
    expect(parse({
      kind: 'review',
      ...review,
    })?.kind).toBe('review')
  })
})
