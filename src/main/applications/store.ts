import { DatabaseSync } from 'node:sqlite'
import {
  recordConfirmedSubmission,
} from '../../shared/application-submission'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { applicationStatuses } from '../../shared/applications'
import type {
  ApplicationInput, JobApplication, ApplicationStatus,
  SavedApplicationDraft,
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

export const savedDraftInputSchema = z.strictObject({
  id: z.string().uuid(),
  expectedJobUpdatedAt: z.number().int().nonnegative(),
  language: z.enum(['fr', 'en']),
  document: z.string().max(200).refine(
    value => !/[\[\],\r\n]/.test(value)
  ),
  draft: z.strictObject({
    letter: z.string().trim().min(20).max(4000),
    strengths: z.array(
      z.string().trim().min(1).max(300)
    ).max(6),
    unknowns: z.array(
      z.string().trim().min(1).max(300)
    ).max(8),
  }),
})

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
    PRAGMA foreign_keys = ON;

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

    CREATE TABLE IF NOT EXISTS application_drafts (
      application_id TEXT PRIMARY KEY
        REFERENCES applications(id) ON DELETE CASCADE,
      job_updated_at INTEGER NOT NULL,
      language TEXT NOT NULL,
      document TEXT NOT NULL,
      draft_json TEXT NOT NULL,
      saved_at INTEGER NOT NULL
    );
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
          url = ?, status = ?, notes = ?, updated_at = MAX(updated_at + 1, ?)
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

  function getDraft(id: string): SavedApplicationDraft | null {
    const key = z.string().uuid().parse(id)

    const row = db.prepare(`
      SELECT * FROM application_drafts
      WHERE application_id = ?
    `).get(key)

    if (!row) return null

    const parsed = savedDraftInputSchema.parse({
      id: String(row.application_id),
      expectedJobUpdatedAt: Number(row.job_updated_at),
      language: row.language,
      document: row.document,
      draft: JSON.parse(String(row.draft_json)),
    })

    return {
      id: parsed.id,
      jobUpdatedAt: parsed.expectedJobUpdatedAt,
      language: parsed.language,
      document: parsed.document,
      draft: parsed.draft,
      savedAt: Number(row.saved_at),
    }
  }

  function saveDraft(raw: unknown): SavedApplicationDraft {
    const input = savedDraftInputSchema.parse(raw)
    const now = Date.now()

    const result = db.prepare(`
      INSERT INTO application_drafts (
        application_id, job_updated_at,
        language, document, draft_json, saved_at
      )
      SELECT id, updated_at, ?, ?, ?, ?
      FROM applications
      WHERE id = ? AND updated_at = ?
      ON CONFLICT(application_id) DO UPDATE SET
        job_updated_at = excluded.job_updated_at,
        language = excluded.language,
        document = excluded.document,
        draft_json = excluded.draft_json,
        saved_at = excluded.saved_at
    `).run(
      input.language,
      input.document,
      JSON.stringify(input.draft),
      now,
      input.id,
      input.expectedJobUpdatedAt,
    )

    if (Number(result.changes) !== 1) {
      throw new Error(
        'The opportunity changed or no longer exists.'
      )
    }

    return getDraft(input.id)!
  }

  function confirmSubmission(raw: unknown): JobApplication {
    const input = z.strictObject({
      id: z.string().uuid(),
      expectedJobUpdatedAt: z.number().int().nonnegative(),
      confirmation: z.string().trim().min(8).max(1000),
      consent: z.literal(true),
    }).parse(raw)

    db.exec('BEGIN IMMEDIATE')

    try {
      const row = db.prepare(`
        SELECT * FROM applications WHERE id = ?
      `).get(input.id)

      if (!row) {
        throw new Error('Application not found.')
      }

      const job = project(row)

      if (job.updatedAt !== input.expectedJobUpdatedAt) {
        throw new Error('The application record changed.')
      }

      const updated = save(recordConfirmedSubmission(
        job, input.confirmation,
      ))

      db.exec('COMMIT')
      return updated
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function remove(id: string): boolean {
    return Number(db.prepare(
      'DELETE FROM applications WHERE id = ?'
    ).run(z.string().uuid().parse(id)).changes) === 1
  }

  return {
    list, save, remove, getDraft, saveDraft, confirmSubmission,
    close: () => db.close(),
  }
}
