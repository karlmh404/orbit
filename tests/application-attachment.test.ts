import { describe, it, expect } from 'vitest'

import {
  identifyCVControl,
  acceptsPDF,
} from '../src/shared/application-attachment'

import {
  makeFormObjective,
  parseFormObjective,
} from '../src/shared/application-form'

const attachment = {
  documentId: '550e8400-e29b-41d4-a716-446655440000',
  sha256: 'a'.repeat(64),
  consent: true as const,
}

const url = 'https://example.com/apply'

describe('Controlled CV attachment', () => {
  it('recognizes English CV inputs', () => {
    expect(identifyCVControl([{
      ref: '1',
      label: 'Upload résumé',
      role: 'file',
    }])?.ref).toBe('1')
  })

  it('recognizes French CV inputs', () => {
    expect(identifyCVControl([{
      ref: '1',
      label: 'Joindre votre CV *',
      role: 'file',
    }])?.ref).toBe('1')
  })

  it('ignores ambiguous attachment controls', () => {
    expect(identifyCVControl([
      { ref: '1', label: 'CV', role: 'file' },
      { ref: '2', label: 'CV', role: 'file' },
    ])).toBeUndefined()
  })

  it('ignores unrelated sensitive document fields', () => {
    expect(identifyCVControl([
      { ref: '1', label: 'Passport', role: 'file' },
      { ref: '2', label: 'Bank statement', role: 'file' },
    ])).toBeUndefined()
  })

  it('ignores non-file and disabled controls', () => {
    expect(identifyCVControl([
      { ref: '1', label: 'CV', role: 'button' },
      {
        ref: '2', label: 'CV',
        role: 'file', disabled: true,
      },
    ])).toBeUndefined()
  })

  it('checks PDF-compatible file types', () => {
    expect(acceptsPDF('.docx,.pdf')).toBe(true)
    expect(acceptsPDF('application/pdf')).toBe(true)
    expect(acceptsPDF('image/png')).toBe(false)
    expect(acceptsPDF('')).toBe(true)
  })

  it('supports attachment-only preparation', () => {
    const objective = makeFormObjective(
      url, {}, attachment,
    )

    expect(parseFormObjective(objective)?.attachment)
      .toEqual(attachment)
  })

  it('rejects empty application tasks', () => {
    expect(() => makeFormObjective(url, {})).toThrow()
  })

  it('rejects invalid document hashes', () => {
    expect(() => makeFormObjective(url, {}, {
      ...attachment,
      sha256: 'invalid',
    })).toThrow()
  })

  it('rejects arbitrary filesystem paths', () => {
    expect(() => makeFormObjective(url, {}, {
      ...attachment,
      documentId: '/home/user/private.pdf',
    })).toThrow()
  })

  it('requires explicit attachment approval', () => {
    const raw = '[orbit-form] ' + JSON.stringify({
      url,
      values: {},
      consent: true,
      attachment: {
        ...attachment,
        consent: false,
      },
    })

    expect(() => parseFormObjective(raw)).toThrow()
  })

  it('rejects additional unauthorized attachment fields', () => {
    const raw = '[orbit-form] ' + JSON.stringify({
      url,
      values: {},
      consent: true,
      attachment: {
        ...attachment,
        path: '/home/user/private.pdf',
      },
    })

    expect(() => parseFormObjective(raw)).toThrow()
  })
})
