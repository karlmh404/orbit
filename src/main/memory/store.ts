import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { memoryCategories } from '../../shared/memory'
import type {
  MemoryFact, MemoryInput, MemoryCategory
} from '../../shared/memory'

export const memoryInputSchema = z.object({
  id: z.string().uuid().optional(),
  category: z.enum(memoryCategories),
  key: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(8000),
}).strict()

export function openMemory(root: string) {
  const directory = join(root, 'memory')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)

  const path = join(directory, 'memory.sqlite')
  const db = new DatabaseSync(path)
  chmodSync(path, 0o600)

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS facts (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS facts_category
      ON facts(category);
  `)

  const projection = (row: Record<string, unknown>): MemoryFact => ({
    id: String(row.id),
    category: String(row.category) as MemoryCategory,
    key: String(row.key),
    value: String(row.value),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  })

  const list = (): MemoryFact[] =>
    db.prepare(
      'SELECT * FROM facts ORDER BY updated_at DESC LIMIT 500'
    ).all().map(projection)

  function save(raw: MemoryInput): MemoryFact {
    const input = memoryInputSchema.parse(raw)
    const now = Date.now()
    const id = input.id ?? randomUUID()

    if (input.id) {
      const result = db.prepare(`
        UPDATE facts
        SET category = ?, key = ?, value = ?, updated_at = ?
        WHERE id = ?
      `).run(input.category, input.key, input.value, now, id)

      if (Number(result.changes) !== 1) {
        throw new Error('Memory not found.')
      }
    } else {
      const count = db.prepare(
        'SELECT COUNT(*) AS count FROM facts'
      ).get()

      if (Number(count?.count) >= 500) {
        throw new Error('Memory capacity reached.')
      }

      db.prepare(`
        INSERT INTO facts
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, input.category, input.key, input.value, now, now)
    }

    return projection(
      db.prepare('SELECT * FROM facts WHERE id = ?').get(id)!
    )
  }

  function remove(id: string): boolean {
    const validated = z.string().uuid().parse(id)
    return Number(db.prepare(
      'DELETE FROM facts WHERE id = ?'
    ).run(validated).changes) === 1
  }

  function search(query: string, limit = 12): MemoryFact[] {
    const terms = query.toLowerCase().trim().split(/\s+/)
      .filter(term => term.length > 1).slice(0, 20)

    if (!terms.length) return []

    return list().map(fact => {
      const text = `${fact.category} ${fact.key} ${fact.value}`
        .toLowerCase()

      const score = terms.reduce(
        (total, term) => total + Number(text.includes(term)), 0
      )
      return { fact, score }
    }).filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, Math.min(50, Math.trunc(limit))))
      .map(item => item.fact)
  }

  return {
    list,
    save,
    remove,
    search,
    close: () => db.close(),
  }
}
