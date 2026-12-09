import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openMemory } from '../src/main/memory/store'

describe('Local memory', () => {
  let root: string
  let db: ReturnType<typeof openMemory>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orbit-memory-'))
    db = openMemory(root)
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates and lists a fact', () => {
    const fact = db.save({
      category: 'skill',
      key: 'Programming',
      value: 'Python',
    })
    expect(db.list()).toEqual([fact])
  })

  it('persists information across restarts', () => {
    const fact = db.save({
      category: 'education',
      key: 'Degree',
      value: 'Computer engineering',
    })
    db.close()
    db = openMemory(root)
    expect(db.list()).toEqual([fact])
  })

  it('updates an existing fact', () => {
    const fact = db.save({
      category: 'preference',
      key: 'Location',
      value: 'Paris',
    })
    db.save({
      id: fact.id,
      category: fact.category,
      key: fact.key,
      value: 'Île-de-France',
    })
    expect(db.list()).toHaveLength(1)
    expect(db.list()[0].value).toBe('Île-de-France')
  })

  it('deletes a fact', () => {
    const fact = db.save({
      category: 'general',
      key: 'Example',
      value: 'Example information',
    })
    expect(db.remove(fact.id)).toBe(true)
    expect(db.list()).toHaveLength(0)
  })

  it('retrieves relevant knowledge', () => {
    db.save({
      category: 'skill',
      key: 'AI',
      value: 'Python and PyTorch',
    })
    db.save({
      category: 'preference',
      key: 'Location',
      value: 'Paris',
    })
    expect(db.search('Python')).toHaveLength(1)
    expect(db.search('Python')[0].category).toBe('skill')
  })

  it('rejects empty memories', () => {
    expect(() => db.save({
      category: 'general',
      key: '',
      value: '',
    })).toThrow()
  })

  it('rejects updates to nonexistent memories', () => {
    expect(() => db.save({
      id: randomUUID(),
      category: 'general',
      key: 'Unknown',
      value: 'Unknown information',
    })).toThrow()
  })
})
