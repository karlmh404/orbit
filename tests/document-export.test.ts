import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest'

import {
  mkdtempSync, rmSync, readFileSync,
  writeFileSync, symlinkSync, statSync,
} from 'node:fs'

import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  safePDFName,
  exportPDF,
} from '../src/main/memory/export'

describe('Secure PDF export', () => {
  let directory: string

  // Tests binary preservation, not PDF rendering.
  const content = Buffer.from(
    '%PDF-1.4\nExample document bytes\n%%EOF'
  )

  beforeEach(() => {
    directory = mkdtempSync(
      join(tmpdir(), 'orbit-export-')
    )
  })

  afterEach(() => {
    rmSync(directory, {
      recursive: true,
      force: true,
    })
  })

  it('preserves the original document bytes', async () => {
    const destination = join(directory, 'CV.pdf')

    await exportPDF(destination, content)

    expect(readFileSync(destination)).toEqual(content)
  })

  it('creates a private file', async () => {
    const destination = join(directory, 'CV.pdf')

    await exportPDF(destination, content)

    expect(statSync(destination).mode & 0o777)
      .toBe(0o600)
  })

  it('never overwrites an existing file', async () => {
    const destination = join(directory, 'CV.pdf')

    writeFileSync(destination, 'existing content')

    await expect(
      exportPDF(destination, content)
    ).rejects.toThrow()

    expect(
      readFileSync(destination, 'utf8')
    ).toBe('existing content')
  })

  it('rejects symlink destinations', async () => {
    const original = join(directory, 'original.pdf')
    const destination = join(directory, 'CV.pdf')

    writeFileSync(original, 'original content')
    symlinkSync(original, destination)

    await expect(
      exportPDF(destination, content)
    ).rejects.toThrow()

    expect(
      readFileSync(original, 'utf8')
    ).toBe('original content')
  })

  it('rejects non-PDF content', async () => {
    await expect(exportPDF(
      join(directory, 'CV.pdf'),
      Buffer.from('not a PDF'),
    )).rejects.toThrow()
  })

  it('rejects non-PDF extensions', async () => {
    await expect(exportPDF(
      join(directory, 'CV.exe'),
      content,
    )).rejects.toThrow()
  })

  it('sanitizes filenames', () => {
    expect(safePDFName('../CV.pdf')).toBe('CV.pdf')
    expect(safePDFName('CV:English')).toBe('CV_English.pdf')
  })

  it('preserves valid PDF filenames', () => {
    expect(safePDFName('CV French.pdf'))
      .toBe('CV French.pdf')
  })
})
