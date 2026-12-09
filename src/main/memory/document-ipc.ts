import { dialog } from 'electron'
import { z } from 'zod'
import { openDocuments } from './documents'
import type { MemoryReply } from '../../shared/memory'

export function registerDocumentIpc(
  handle: (channel: string, run: (value: unknown) => unknown) => void,
  root: string
) {
  let store: ReturnType<typeof openDocuments> | undefined
  let importing = false

  const database = () => store ??= openDocuments(root)

  function execute<T>(action: () => T): MemoryReply<T> {
    try {
      return { ok: true, value: action() }
    } catch {
      return { ok: false, message: 'Document operation failed.' }
    }
  }

  handle('documents:list', () =>
    execute(() => database().list()))

  handle('documents:read', value =>
    execute(() => database().read(z.string().uuid().parse(value))))

  handle('documents:remove', value =>
    execute(() => database().remove(z.string().uuid().parse(value))))

  handle('documents:import', async () => {
    if (importing) {
      return { ok: false, message: 'An import is already running.' }
    }

    importing = true

    try {
      const selection = await dialog.showOpenDialog({
        title: 'Import document into Orbit',
        properties: ['openFile'],
        filters: [{
          name: 'Documents',
          extensions: ['pdf', 'txt', 'md'],
        }],
      })

      if (selection.canceled || !selection.filePaths[0]) {
        return { ok: true, value: null }
      }

      const document = await database()
        .importFile(selection.filePaths[0])

      return { ok: true, value: document }
    } catch {
      return {
        ok: false,
        message: 'Import failed. Use a readable PDF, UTF-8 TXT or Markdown file under 20 MB with extractable text.',
      }
    } finally {
      importing = false
    }
  })

  return () => {
    store?.close()
    store = undefined
  }
}
