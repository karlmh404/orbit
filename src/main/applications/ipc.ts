import { z } from 'zod'
import type { ModelProvider } from '../model-provider'
import {
  draftRequestSchema,
  generateApplicationDraft,
} from './draft'
import {
  openApplications, applicationSchema,
  DuplicateApplication,
} from './store'
import type {
  ApplicationReply
} from '../../shared/applications'

export function registerApplicationsIpc(
  handle: (channel: string, run: (value: unknown) => unknown) => void,
  root: string,
  provider: Pick<ModelProvider, 'stream'>,
  agentBusy: () => boolean,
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

  let preparing = false

  handle('applications:prepare', async value => {
    if (preparing || agentBusy()) {
      return {
        ok: false,
        message: 'Finish the current task before preparing an application.',
      }
    }

    const parsed = draftRequestSchema.safeParse(value)

    if (!parsed.success) {
      return {
        ok: false,
        message: 'Invalid application drafting request.',
      }
    }

    preparing = true

    try {
      store ??= openApplications(root)

      const job = store.list().find(
        item => item.id === parsed.data.id
      )

      if (!job) {
        return {
          ok: false,
          message: 'Application not found.',
        }
      }

      const draft = await generateApplicationDraft(
        provider, root, job, parsed.data,
      )

      return {
        ok: true,
        value: draft,
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error
          ? error.message.slice(0, 240)
          : 'Application preparation failed.',
      }
    } finally {
      preparing = false
    }
  })

  handle('applications:draft:get', value =>
    execute(db => db.getDraft(
      z.string().uuid().parse(value)
    )))

  handle('applications:draft:save', value =>
    execute(db => db.saveDraft(value)))

  handle('applications:confirm-submission', value =>
    execute(db => db.confirmSubmission(value)))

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
