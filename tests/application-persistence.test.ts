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
  applicationPackage,
} from '../src/shared/application-package'

import type {
  JobApplication,
  SaveApplicationDraftInput,
} from '../src/shared/applications'

describe('Persistent application drafts', () => {
  let root: string
  let db: ReturnType<typeof openApplications>
  let job: JobApplication
  let input: SaveApplicationDraftInput

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orbit-drafts-'))
    db = openApplications(root)

    job = db.save({
      company: 'Example Company',
      title: 'Software Engineer Intern',
      location: 'Paris',
      url: 'https://example.com/job',
      status: 'found',
      notes: 'Python software development.',
    })

    input = {
      id: job.id,
      expectedJobUpdatedAt: job.updatedAt,
      language: 'en',
      document: 'CV.pdf',
      draft: {
        letter: 'I am applying for this software engineering internship.',
        strengths: ['Python'],
        unknowns: ['Start date'],
      },
    }
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('saves and restores a draft', () => {
    const saved = db.saveDraft(input)

    expect(db.getDraft(job.id)).toEqual(saved)
    expect(saved.draft).toEqual(input.draft)
  })

  it('persists across database restarts', () => {
    const saved = db.saveDraft(input)

    db.close()
    db = openApplications(root)

    expect(db.getDraft(job.id)).toEqual(saved)
  })

  it('updates an edited draft', () => {
    db.saveDraft(input)

    const edited = {
      ...input,
      draft: {
        ...input.draft,
        letter: 'Here is my revised motivation letter for the position.',
      },
    }

    db.saveDraft(edited)

    expect(db.getDraft(job.id)?.draft.letter)
      .toBe(edited.draft.letter)
  })

  it('returns null when no draft exists', () => {
    expect(db.getDraft(job.id)).toBeNull()
  })

  it('rejects saves against an outdated job', () => {
    db.saveDraft(input)

    db.save({
      id: job.id,
      company: job.company,
      title: 'Updated position',
      location: job.location,
      url: job.url,
      status: job.status,
      notes: job.notes,
    })

    expect(() => db.saveDraft(input)).toThrow()
    expect(db.getDraft(job.id)?.draft).toEqual(input.draft)
  })

  it('deletes drafts with their opportunity', () => {
    db.saveDraft(input)
    db.remove(job.id)

    expect(db.getDraft(job.id)).toBeNull()
  })

  it('rejects invalid draft content', () => {
    expect(() => db.saveDraft({
      ...input,
      draft: { ...input.draft, letter: '' },
    })).toThrow()
  })

  it('creates a complete application package', () => {
    const output = applicationPackage(
      job, input.draft, 'en',
    )

    expect(output).toContain(job.company)
    expect(output).toContain(job.url)
    expect(output).toContain(input.draft.letter)
    expect(output).toContain('Python')
    expect(output).toContain('Start date')
  })
})
