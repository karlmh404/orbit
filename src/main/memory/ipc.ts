import { z } from 'zod'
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
