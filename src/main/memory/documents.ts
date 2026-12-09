import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync, constants } from 'node:fs'
import { open, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join, basename, extname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { MemoryDocument } from '../../shared/memory'

const runFile = promisify(execFile)
const MAX_BYTES = 20 * 1024 * 1024
const MAX_TEXT = 200_000
const MAX_DOCUMENTS = 50

export function openDocuments(root: string) {
  const directory = join(root, 'memory')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)

  const path = join(directory, 'documents.sqlite')
  const db = new DatabaseSync(path)
  chmodSync(path, 0o600)

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      format TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT UNIQUE NOT NULL,
      content BLOB NOT NULL,
      text TEXT NOT NULL,
      imported_at INTEGER NOT NULL
    );
  `)

  const fields = `
    id, name, format, size, sha256,
    imported_at, length(text) AS characters
  `

  const project = (
    row: Record<string, unknown>
  ): MemoryDocument => ({
    id: String(row.id),
    name: String(row.name),
    format: String(row.format) as 'pdf' | 'txt',
    size: Number(row.size),
    sha256: String(row.sha256),
    characters: Number(row.characters),
    importedAt: Number(row.imported_at),
  })

  function list(): MemoryDocument[] {
    return db.prepare(`
      SELECT ${fields}
      FROM documents ORDER BY imported_at DESC
    `).all().map(project)
  }

  async function importFile(filename: string) {
    const name = basename(filename)
      .replace(/[\x00-\x1f\x7f]/g, '')
    const extension = extname(name).toLowerCase()

    if (!['.pdf', '.txt', '.md'].includes(extension)) {
      throw new Error('Unsupported document format.')
    }

    const file = await open(filename,
      constants.O_RDONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK
    )

    let content: Buffer

    try {
      const info = await file.stat()

      if (!info.isFile() || info.size === 0 ||
          info.size > MAX_BYTES) {
        throw new Error('Invalid document size.')
      }

      const buffer = Buffer.alloc(info.size + 1)
      let total = 0

      while (total < buffer.length) {
        const { bytesRead } = await file.read(
          buffer, total, buffer.length - total, total
        )
        if (!bytesRead) break
        total += bytesRead
      }

      if (total !== info.size) {
        throw new Error('Document changed during import.')
      }

      content = buffer.subarray(0, total)
    } finally {
      await file.close()
    }

    const sha256 = createHash('sha256')
      .update(content).digest('hex')

    const existing = db.prepare(`
      SELECT ${fields} FROM documents WHERE sha256 = ?
    `).get(sha256)

    if (existing) return project(existing)

    const count = db.prepare(
      'SELECT COUNT(*) AS count FROM documents'
    ).get()

    if (Number(count?.count) >= MAX_DOCUMENTS) {
      throw new Error('Document capacity reached.')
    }

    const format = extension === '.pdf' ? 'pdf' : 'txt'
    let text: string

    if (format === 'pdf') {
      if (!content.subarray(0, 1024).includes('%PDF-')) {
        throw new Error('Invalid PDF document.')
      }

      const temporary = await mkdtemp(
        join(directory, 'extract-')
      )

      try {
        const input = join(temporary, 'input.pdf')
        await writeFile(input, content, { mode: 0o600 })

        const result = await runFile('/usr/bin/pdftotext', [
          '-layout', '-enc', 'UTF-8', input, '-'
        ], {
          encoding: 'utf8',
          timeout: 15_000,
          maxBuffer: 2 * 1024 * 1024,
        })

        text = result.stdout
      } finally {
        await rm(temporary, { recursive: true, force: true })
      }
    } else {
      text = new TextDecoder('utf-8', { fatal: true })
        .decode(content)

      if (text.includes('\0')) {
        throw new Error('Invalid text document.')
      }
    }

    text = text.replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      .trim()

    if (!text) {
      throw new Error(
        'No extractable text. Scanned PDFs require OCR.'
      )
    }

    if (text.length > MAX_TEXT) {
      throw new Error('Document text exceeds the import limit.')
    }

    const id = randomUUID()

    // Prevent duplicate imports even if requests overlap.
    db.prepare(`
      INSERT INTO documents
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sha256) DO NOTHING
    `).run(id, name, format, content.length,
      sha256, content, text, Date.now())

    return project(db.prepare(`
      SELECT ${fields} FROM documents WHERE sha256 = ?
    `).get(sha256)!)
  }

  function read(id: string): string {
    const row = db.prepare(
      'SELECT text FROM documents WHERE id = ?'
    ).get(id)

    if (!row) throw new Error('Document not found.')
    return String(row.text)
  }

  function readPDF(id: string): {
    name: string
    content: Buffer
    sha256: string
  } {
    const row = db.prepare(`
      SELECT name, format, size, content, sha256
      FROM documents WHERE id = ?
    `).get(id)

    if (!row || row.format !== 'pdf') {
      throw new Error('PDF document not found.')
    }

    if (!(row.content instanceof Uint8Array)) {
      throw new Error('Invalid stored PDF content.')
    }

    const content = Buffer.from(row.content)

    if (
      content.length === 0 ||
      content.length > MAX_BYTES ||
      content.length !== Number(row.size) ||
      !content.subarray(0, 1024).includes('%PDF-')
    ) {
      throw new Error('Stored PDF is invalid.')
    }

    const sha256 = createHash('sha256')
      .update(content).digest('hex')

    if (sha256 !== String(row.sha256)) {
      throw new Error('PDF integrity verification failed.')
    }

    return {
      name: basename(String(row.name))
        .replace(/[\\x00-\\x1f\\x7f]/g, ''),
      content,
      sha256,
    }
  }

  function remove(id: string): boolean {
    return Number(db.prepare(
      'DELETE FROM documents WHERE id = ?'
    ).run(id).changes) === 1
  }

  return {
    list, importFile, read, readPDF, remove,
    close: () => db.close(),
  }
}
