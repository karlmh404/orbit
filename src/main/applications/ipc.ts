import { z } from 'zod'
import {
  openApplications, applicationSchema,
  DuplicateApplication,
} from './store'
import type {
  ApplicationReply
} from '../../shared/applications'

export function registerApplicationsIpc(
  handle: (channel: string, run: (value: unknown) => unknown) => void,
  root: string
) {
  let store: ReturnType<typeof openApplications> | undefined

  function execute<T>(
    action: (db: ReturnType<typeof openApplications>) => T
  ): ApplicationReply<T> {
    try {
      store ??= openApplications(root)
      return { ok: true, value: action(store) }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof DuplicateApplication
          ? error.message
          : 'Application operation failed. Check the information and URL.',
      }
    }
  }

  handle('applications:list', () =>
    execute(db => db.list()))

  handle('applications:save', value =>
    execute(db => db.save(applicationSchema.parse(value))))

  handle('applications:remove', value =>
    execute(db => db.remove(z.string().uuid().parse(value))))

  return () => {
    store?.close()
    store = undefined
  }
}
