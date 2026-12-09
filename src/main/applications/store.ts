import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { applicationStatuses } from '../../shared/applications'
import type {
  ApplicationInput, JobApplication, ApplicationStatus,
} from '../../shared/applications'

export class DuplicateApplication extends Error {}

export function canonicalJobURL(value: string): string {
  const url = new URL(value)

  if (!['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password) {
    throw new Error('Invalid job URL.')
  }

  for (const key of [...url.searchParams.keys()]) {
    if (/(token|password|secret|credential|session|email)/i.test(key)) {
      throw new Error('Private parameters are not allowed.')
    }

    if (/^(utm_.+|fbclid|gclid|msclkid)$/i.test(key)) {
      url.searchParams.delete(key)
    }
  }

  if (!/^#(?:\/|!)/.test(url.hash)) url.hash = ''
  url.searchParams.sort()

  return url.href
}

export const applicationSchema = z.object({
  id: z.string().uuid().optional(),
  company: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(300),
  location: z.string().trim().max(200),
  url: z.string().trim().min(1).max(3000),
  status: z.enum(applicationStatuses),
  notes: z.string().trim().max(12000),
}).strict()

export function openApplications(root: string) {
  const directory = join(root, 'applications')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)

  const path = join(directory, 'applications.sqlite')
  const db = new DatabaseSync(path)
  chmodSync(path, 0o600)

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;

    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      company TEXT NOT NULL,
      title TEXT NOT NULL,
      location TEXT NOT NULL,
      url TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL,
      notes TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS applications_status
      ON applications(status);
  `)

  const project = (
    row: Record<string, unknown>
  ): JobApplication => ({
    id: String(row.id),
    company: String(row.company),
    title: String(row.title),
    location: String(row.location),
    url: String(row.url),
    status: String(row.status) as ApplicationStatus,
    notes: String(row.notes),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  })

  function list(): JobApplication[] {
    return db.prepare(`
      SELECT * FROM applications
      ORDER BY updated_at DESC
    `).all().map(project)
  }

  function save(raw: ApplicationInput): JobApplication {
    const input = applicationSchema.parse(raw)
    const url = canonicalJobURL(input.url)
    const id = input.id ?? randomUUID()
    const now = Date.now()

    const duplicate = db.prepare(`
      SELECT id FROM applications WHERE url = ?
    `).get(url)

    if (duplicate && duplicate.id !== id) {
      throw new DuplicateApplication(
        'This job is already in your tracker.'
      )
    }

    if (input.id) {
      const result = db.prepare(`
        UPDATE applications SET
          company = ?, title = ?, location = ?,
          url = ?, status = ?, notes = ?, updated_at = ?
        WHERE id = ?
      `).run(
        input.company, input.title, input.location,
        url, input.status, input.notes, now, id
      )

      if (Number(result.changes) !== 1) {
        throw new Error('Application not found.')
      }
    } else {
      db.prepare(`
        INSERT INTO applications
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, input.company, input.title, input.location,
        url, input.status, input.notes, now, now
      )
    }

    return project(db.prepare(
      'SELECT * FROM applications WHERE id = ?'
    ).get(id)!)
  }

  function remove(id: string): boolean {
    return Number(db.prepare(
      'DELETE FROM applications WHERE id = ?'
    ).run(z.string().uuid().parse(id)).changes) === 1
  }

  return {
    list, save, remove,
    close: () => db.close(),
  }
}
