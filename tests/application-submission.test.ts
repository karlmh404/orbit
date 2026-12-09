import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  openApplications,
} from '../src/main/applications/store'

import {
  canRecordSubmission,
  recordConfirmedSubmission,
} from '../src/shared/application-submission'

import type {
  JobApplication,
} from '../src/shared/applications'

describe('Application submission tracking', () => {
  let root: string
  let db: ReturnType<typeof openApplications>
  let job: JobApplication

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-submission-')
    )

    db = openApplications(root)

    job = db.save({
      company: 'Example Company',
      title: 'Software Engineer Intern',
      location: 'Paris',
      url: 'https://example.com/job',
      status: 'prepared',
      notes: 'Existing opportunity notes.',
    })
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  function request() {
    return {
      id: job.id,
      expectedJobUpdatedAt: job.updatedAt,
      confirmation: 'Application received. Reference 12345.',
      consent: true,
    }
  }

  it('allows recording prepared applications', () => {
    expect(canRecordSubmission(job)).toBe(true)
  })

  it('rejects repeated submission records', () => {
    expect(canRecordSubmission({
      ...job,
      status: 'applied',
    })).toBe(false)
  })

  it('protects interview and offer statuses', () => {
    expect(canRecordSubmission({
      ...job,
      status: 'interview',
    })).toBe(false)

    expect(canRecordSubmission({
      ...job,
      status: 'offer',
    })).toBe(false)
  })

  it('records explicit user confirmation', () => {
    const saved = db.confirmSubmission(request())

    expect(saved.status).toBe('applied')
    expect(saved.notes).toContain(
      '[User-confirmed submission]'
    )
    expect(saved.notes).toContain('Reference 12345')
  })

  it('preserves existing opportunity notes', () => {
    const saved = db.confirmSubmission(request())

    expect(saved.notes).toContain(job.notes)
  })

  it('requires explicit consent', () => {
    expect(() => db.confirmSubmission({
      ...request(),
      consent: false,
    })).toThrow()
  })

  it('rejects missing confirmation evidence', () => {
    expect(() => db.confirmSubmission({
      ...request(),
      confirmation: '',
    })).toThrow()
  })

  it('rejects stale application records', () => {
    db.confirmSubmission(request())

    expect(() =>
      db.confirmSubmission(request())
    ).toThrow()
  })

  it('rejects duplicate submissions with a fresh version', () => {
    const saved = db.confirmSubmission(request())

    expect(() => db.confirmSubmission({
      ...request(),
      expectedJobUpdatedAt: saved.updatedAt,
    })).toThrow()
  })

  it('preserves a record after a rejected duplicate', () => {
    const saved = db.confirmSubmission(request())

    expect(() =>
      db.confirmSubmission(request())
    ).toThrow()

    expect(db.list()[0]).toEqual(saved)
  })

  it('bounds submission notes', () => {
    const result = recordConfirmedSubmission({
      ...job,
      notes: 'a'.repeat(12000),
    }, 'Application successfully received.')

    expect(result.notes.length)
      .toBeLessThanOrEqual(12000)

    expect(result.notes).toContain(
      'Application successfully received.'
    )
  })

  it('persists confirmation across restarts', () => {
    db.confirmSubmission(request())

    db.close()
    db = openApplications(root)

    expect(db.list()[0].status).toBe('applied')
    expect(db.list()[0].notes).toContain('Reference 12345')
  })
})
