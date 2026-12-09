import { describe, it, expect } from 'vitest'
import {
  parseMemoryRequest,
  selectFacts,
  documentExcerpt,
  retrieveTaskMemory,
} from '../src/main/memory/retrieval'
import type { MemoryFact } from '../src/shared/memory'

describe('Agent memory retrieval', () => {
  it('requires explicit authorization', () => {
    expect(parseMemoryRequest('Find internships'))
      .toBeUndefined()
  })

  it('recognizes memory authorization', () => {
    expect(parseMemoryRequest('[memory] Find internships'))
      .toEqual({
        query: 'Find internships',
        documents: [],
      })
  })

  it('limits document selection', () => {
    expect(parseMemoryRequest(
      '[memory:a.pdf,b.pdf,c.pdf] Find internships'
    )?.documents).toEqual(['a.pdf', 'b.pdf'])
  })

  it('avoids unauthorized database access', () => {
    expect(retrieveTaskMemory(
      '/nonexistent/orbit-test', 'Browse the web'
    )).toBeUndefined()
  })

  it('excludes identity facts', () => {
    const facts: MemoryFact[] = [
      {
        id: '1',
        category: 'identity',
        key: 'Private identity',
        value: 'Private information',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: '2',
        category: 'skill',
        key: 'Programming',
        value: 'Python',
        createdAt: 1,
        updatedAt: 1,
      },
    ]

    expect(selectFacts(facts, 'Python')).toEqual([
      {
        category: 'skill',
        key: 'Programming',
        value: 'Python',
      },
    ])
  })

  it('bounds document context', () => {
    expect(documentExcerpt(
      'Python machine learning '.repeat(500),
      'Python'
    ).length).toBeLessThanOrEqual(4000)
  })

  it('omits email addresses', () => {
    expect(documentExcerpt(
      'Contact example@example.com',
      'Contact'
    )).not.toContain('example@example.com')
  })
})
