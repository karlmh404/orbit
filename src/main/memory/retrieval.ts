import { openMemory } from './store'
import { openDocuments } from './documents'
import type { MemoryFact } from '../../shared/memory'

export interface TaskMemoryContext {
  status: 'ready' | 'unavailable'
  facts: {
    category: string
    key: string
    value: string
  }[]
  documents: {
    name: string
    excerpt: string
  }[]
  missingDocuments: string[]
}

const permittedCategories = new Set([
  'education', 'experience', 'skill', 'project',
  'preference', 'objective', 'language',
])

const stopWords = new Set([
  'the', 'and', 'for', 'with', 'find', 'search',
  'une', 'des', 'les', 'pour', 'dans', 'avec',
  'mon', 'mes', 'sur', 'that', 'this', 'from',
])

export function parseMemoryRequest(objective: string) {
  const match = /^\[memory(?::([^\]\n]{1,240}))?\]\s*/i
    .exec(objective)

  if (!match) return undefined

  return {
    query: objective.slice(match[0].length).trim(),
    documents: [...new Set(
      (match[1] ?? '').split(',')
        .map(name => name.trim())
        .filter(Boolean)
    )].slice(0, 2),
  }
}

function tokens(text: string): string[] {
  return [...new Set(
    text.toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}+#.-]{3,}/gu) ?? []
  )].filter(word => !stopWords.has(word)).slice(0, 40)
}

function relevance(text: string, query: string): number {
  const available = new Set(tokens(text))
  return tokens(query).reduce(
    (score, word) => score + Number(available.has(word)), 0
  )
}

function sanitize(text: string): string {
  return text
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
      '[email omitted]'
    )
}

export function selectFacts(
  facts: MemoryFact[], query: string
): TaskMemoryContext['facts'] {
  const ranked = facts
    .filter(fact => permittedCategories.has(fact.category))
    .map(fact => ({
      fact,
      score: relevance(
        `${fact.category} ${fact.key} ${fact.value}`, query
      ),
    }))
    .sort((a, b) =>
      b.score - a.score ||
      b.fact.updatedAt - a.fact.updatedAt
    )

  let remaining = 3500
  const result: TaskMemoryContext['facts'] = []

  for (const { fact } of ranked.slice(0, 14)) {
    if (remaining < 100) break

    const key = sanitize(fact.key).slice(0, 120)
    const value = sanitize(fact.value)
      .slice(0, Math.min(600, remaining - key.length))

    remaining -= key.length + value.length

    result.push({
      category: fact.category,
      key,
      value,
    })
  }

  return result
}

export function documentExcerpt(
  text: string, query: string, limit = 4000
): string {
  const cleaned = sanitize(text).trim()

  if (cleaned.length <= limit) return cleaned

  const chunks = cleaned.match(/[\s\S]{1,700}/g) ?? []
  const ranked = chunks.map((chunk, index) => ({
    chunk, index, score: relevance(chunk, query),
  })).sort((a, b) =>
    b.score - a.score || a.index - b.index
  )

  const selected = new Set<number>([0])

  for (const item of ranked) {
    if (selected.size >= Math.max(1, Math.floor(limit / 700))) {
      break
    }
    selected.add(item.index)
  }

  return [...selected].sort((a, b) => a - b)
    .map(index => chunks[index])
    .join('\n[...]\n')
    .slice(0, limit)
}

export function retrieveTaskMemory(
  root: string, objective: string
): TaskMemoryContext | undefined {
  const request = parseMemoryRequest(objective)

  if (!request) return undefined

  const result: TaskMemoryContext = {
    status: 'ready',
    facts: [],
    documents: [],
    missingDocuments: [],
  }

  try {
    const memory = openMemory(root)

    try {
      result.facts = selectFacts(memory.list(), request.query)
    } finally {
      memory.close()
    }

    if (request.documents.length) {
      const library = openDocuments(root)

      try {
        const available = library.list()

        for (const name of request.documents) {
          const matches = available.filter(
            document => document.name === name
          )

          if (matches.length !== 1) {
            result.missingDocuments.push(name)
            continue
          }

          const document = matches[0]

          result.documents.push({
            name: document.name,
            excerpt: documentExcerpt(
              library.read(document.id), request.query
            ),
          })
        }
      } finally {
        library.close()
      }
    }

    return result
  } catch {
    return {
      status: 'unavailable',
      facts: [],
      documents: [],
      missingDocuments: request.documents,
    }
  }
}
