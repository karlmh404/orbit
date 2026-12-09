import {
  describe, it, expect, beforeEach, afterEach
} from 'vitest'
import {
  mkdtempSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDocuments } from '../src/main/memory/documents'

describe('Local document library', () => {
  let root: string
  let store: ReturnType<typeof openDocuments>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orbit-documents-'))
    store = openDocuments(root)
  })

  afterEach(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })

  function fixture(name: string, text: string) {
    const path = join(root, name)
    writeFileSync(path, text)
    return path
  }

  it('imports and extracts a text document', async () => {
    const document = await store.importFile(
      fixture('cv.txt', 'Python and machine learning')
    )

    expect(store.list()).toHaveLength(1)
    expect(store.read(document.id))
      .toBe('Python and machine learning')
  })

  it('prevents duplicate imports', async () => {
    const path = fixture('cv.txt', 'Example CV')
    const first = await store.importFile(path)
    const second = await store.importFile(path)

    expect(first.id).toBe(second.id)
    expect(store.list()).toHaveLength(1)
  })

  it('persists documents across restarts', async () => {
    const document = await store.importFile(
      fixture('profile.md', '# Personal profile')
    )

    store.close()
    store = openDocuments(root)

    expect(store.read(document.id)).toBe('# Personal profile')
  })

  it('deletes documents', async () => {
    const document = await store.importFile(
      fixture('example.txt', 'Temporary document')
    )

    expect(store.remove(document.id)).toBe(true)
    expect(store.list()).toHaveLength(0)
    expect(() => store.read(document.id)).toThrow()
  })

  it('rejects unsupported files', async () => {
    await expect(store.importFile(
      fixture('example.sh', 'echo example')
    )).rejects.toThrow()
  })

  it('rejects invalid PDFs', async () => {
    await expect(store.importFile(
      fixture('fake.pdf', 'This is not a PDF')
    )).rejects.toThrow()
  })

  it('rejects empty documents', async () => {
    await expect(store.importFile(
      fixture('empty.txt', '')
    )).rejects.toThrow()
  })
})
