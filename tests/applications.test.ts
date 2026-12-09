import {
  describe, it, expect, beforeEach, afterEach
} from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  openApplications,
  canonicalJobURL,
  DuplicateApplication,
} from '../src/main/applications/store'
import type {
  ApplicationInput
} from '../src/shared/applications'

describe('Application tracker', () => {
  let root: string
  let db: ReturnType<typeof openApplications>

  const example: ApplicationInput = {
    company: 'Example Company',
    title: 'AI Engineer Intern',
    location: 'Paris',
    url: 'https://example.com/careers/123',
    status: 'found',
    notes: 'Six-month internship',
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orbit-applications-'))
    db = openApplications(root)
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates an application', () => {
    const saved = db.save(example)
    expect(db.list()).toEqual([saved])
  })

  it('detects duplicates with tracking parameters', () => {
    db.save(example)

    expect(() => db.save({
      ...example,
      url: example.url + '?utm_source=test',
    })).toThrow(DuplicateApplication)
  })

  it('preserves meaningful job identifiers', () => {
    expect(canonicalJobURL(
      'https://example.com/jobs?id=123&utm_source=test'
    )).toBe('https://example.com/jobs?id=123')
  })

  it('persists records across restarts', () => {
    const saved = db.save(example)
    db.close()
    db = openApplications(root)
    expect(db.list()).toEqual([saved])
  })

  it('updates application status', () => {
    const saved = db.save(example)

    db.save({
      ...example,
      id: saved.id,
      status: 'applied',
    })

    expect(db.list()).toHaveLength(1)
    expect(db.list()[0].status).toBe('applied')
  })

  it('deletes an application', () => {
    const saved = db.save(example)
    expect(db.remove(saved.id)).toBe(true)
    expect(db.list()).toHaveLength(0)
  })

  it('rejects local file URLs', () => {
    expect(() => db.save({
      ...example,
      url: 'file:///etc/passwd',
    })).toThrow()
  })

  it('rejects sensitive URL parameters', () => {
    expect(() => db.save({
      ...example,
      url: example.url + '?token=private',
    })).toThrow()
  })
})
