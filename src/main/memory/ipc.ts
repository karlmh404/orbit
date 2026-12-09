import { z } from 'zod'
import { BrowserWindow, dialog } from 'electron'
import { openDocuments } from './documents'
import { exportPDF, safePDFName } from './export'
import { registerDocumentIpc } from './document-ipc'
import { openMemory, memoryInputSchema } from './store'
import type { MemoryReply } from '../../shared/memory'

export function registerMemoryIpc(
  handle: (channel: string, run: (value: unknown) => unknown) => void,
  root: string
) {
  const closeDocuments = registerDocumentIpc(handle, root)
  let store: ReturnType<typeof openMemory> | undefined

  function execute<T>(
    action: (db: ReturnType<typeof openMemory>) => T
  ): MemoryReply<T> {
    try {
      store ??= openMemory(root)
      return { ok: true, value: action(store) }
    } catch {
      return {
        ok: false,
        message: 'Memory operation failed. Check the input and storage.',
      }
    }
  }

  let exporting = false

  handle('documents:export-pdf', async value => {
    if (exporting) {
      return {
        ok: false,
        message: 'A document export is already in progress.',
      }
    }

    const parsed = z.string().uuid().safeParse(value)

    if (!parsed.success) {
      return {
        ok: false,
        message: 'Invalid document identifier.',
      }
    }

    exporting = true

    try {
      const library = openDocuments(root)

      let pdf: ReturnType<typeof library.readPDF>

      try {
        pdf = library.readPDF(parsed.data)
      } finally {
        library.close()
      }

      const options = {
        title: 'Export application PDF',
        defaultPath: safePDFName(pdf.name),
        filters: [{
          name: 'PDF documents',
          extensions: ['pdf'],
        }],
      }

      const window = BrowserWindow.getFocusedWindow()

      const selected = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options)

      if (selected.canceled || !selected.filePath) {
        return { ok: true, value: null }
      }

      await exportPDF(selected.filePath, pdf.content)

      return {
        ok: true,
        value: { name: pdf.name },
      }
    } catch {
      return {
        ok: false,
        message: 'PDF export failed. Choose an unused PDF filename and verify the selected document.',
      }
    } finally {
      exporting = false
    }
  })

  handle('memory:list', () =>
    execute(db => db.list()))

  handle('memory:save', value =>
    execute(db => db.save(memoryInputSchema.parse(value))))

  handle('memory:remove', value =>
    execute(db => db.remove(z.string().uuid().parse(value))))

  return () => {
    closeDocuments()
    store?.close()
    store = undefined
  }
}
