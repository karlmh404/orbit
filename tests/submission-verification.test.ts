import { describe, it, expect } from 'vitest'

import {
  detectSubmission,
  formatSubmissionEvidence,
} from '../src/shared/submission-verification'

const page = {
  url: 'https://careers.example.com/confirmation',
  title: 'Application confirmation',
  text: 'Thank you for your application.',
}

describe('Browser submission verification', () => {
  it('recognizes English confirmation messages', () => {
    expect(detectSubmission(page)).toBeDefined()
  })

  it('recognizes French confirmation messages', () => {
    expect(detectSubmission({
      ...page,
      text: 'Votre candidature a bien été envoyée.',
    })).toBeDefined()
  })

  it('recognizes successful submission wording', () => {
    expect(detectSubmission({
      ...page,
      text: 'Your application has been submitted.',
    })).toBeDefined()
  })

  it('does not interpret generic thanks as confirmation', () => {
    expect(detectSubmission({
      ...page,
      text: 'Thank you for visiting our website.',
    })).toBeUndefined()
  })

  it('rejects explicit submission failures', () => {
    expect(detectSubmission({
      ...page,
      text: 'Submission failed. Thank you for your application.',
    })).toBeUndefined()
  })

  it('rejects conditional confirmation wording', () => {
    expect(detectSubmission({
      ...page,
      text: 'Once your application has been submitted, you will receive an email.',
    })).toBeUndefined()
  })

  it('rejects confirmation previews', () => {
    expect(detectSubmission({
      ...page,
      text: 'Preview confirmation: Thank you for your application.',
    })).toBeUndefined()
  })

  it('rejects authentication pages', () => {
    expect(detectSubmission({
      ...page,
      intervention: 'authentication',
    })).toBeUndefined()
  })

  it('rejects blocked pages', () => {
    expect(detectSubmission({
      ...page,
      obstacle: { kind: 'overlay' },
    })).toBeUndefined()
  })

  it('rejects non-HTTPS destinations', () => {
    expect(detectSubmission({
      ...page,
      url: 'http://example.com/confirmation',
    })).toBeUndefined()
  })

  it('does not retain private URL parameters', () => {
    const result = detectSubmission({
      ...page,
      url: page.url + '?token=private',
    })

    expect(result?.source)
      .toBe('https://careers.example.com')

    expect(result?.source)
      .not.toContain('private')
  })

  it('formats confirmation evidence for review', () => {
    const result = detectSubmission(
      page, 1700000000000,
    )!

    const formatted =
      formatSubmissionEvidence(result)

    expect(formatted).toContain(
      'Browser-detected confirmation'
    )

    expect(formatted).toContain(
      'https://careers.example.com'
    )
  })
})
