import { z } from 'zod'

import {
  campaignInputSchema,
  type CampaignInput,
  type SchedulerReply,
} from '../../shared/scheduler'

import type { openScheduler } from './store'

export function registerSchedulerIpc(
  handle: (
    channel: string,
    run: (value: unknown) => unknown,
  ) => void,
  store: ReturnType<typeof openScheduler>,
  controls?: {
    runNow(id: string): boolean
    stop(id: string): boolean
  },
) {
  function execute<T>(
    action: () => T,
  ): SchedulerReply<T> {
    try {
      return {
        ok: true,
        value: action(),
      }
    } catch {
      return {
        ok: false,
        message: 'Campaign operation failed. Check the configuration.',
      }
    }
  }

  function ensureEditable(id?: string) {
    if (
      id &&
      store.active()?.campaignId === id
    ) {
      throw new Error(
        'Finish the active execution before editing this campaign.'
      )
    }
  }

  handle('scheduler:run-now', value =>
    execute(() => controls?.runNow(
      z.string().uuid().parse(value)
    ) ?? false)
  )

  handle('scheduler:stop', value =>
    execute(() => controls?.stop(
      z.string().uuid().parse(value)
    ) ?? false)
  )

  handle('scheduler:leads', () =>
    execute(() => store.leads())
  )

  handle('scheduler:review-lead', value =>
    execute(() => {
      const input = z.strictObject({
        id: z.string().uuid(),
        status: z.enum(['reviewed', 'dismissed']),
      }).parse(value)

      return store.reviewLead(
        input.id,
        input.status,
      )
    })
  )

  handle('scheduler:state', () =>
    execute(() => ({
      campaigns: store.list(),
      active: store.active() ?? null,
    }))
  )

  handle('scheduler:save', value =>
    execute(() => {
      const input = campaignInputSchema.parse(value)

      ensureEditable(input.id)

      return store.save(input)
    })
  )

  handle('scheduler:set-enabled', value =>
    execute(() => {
      const input = z.strictObject({
        id: z.string().uuid(),
        enabled: z.boolean(),
      }).parse(value)

      const campaign = store.get(input.id)

      if (!campaign) {
        throw new Error('Campaign not found.')
      }

      // Disabling does not interrupt an existing execution.
      // It prevents future scheduled launches.

      const updated: CampaignInput = {
        id: campaign.id,
        name: campaign.name,
        target: campaign.target,
        location: campaign.location,
        startDate: campaign.startDate,
        duration: campaign.duration,
        model: campaign.model,
        interval: campaign.interval,
        enabled: input.enabled,
        retryInterruptedResearch:
          campaign.retryInterruptedResearch,
        actions: campaign.actions,
        minutes: campaign.minutes,
      }

      return store.save(updated)
    })
  )

  handle('scheduler:remove', value =>
    execute(() =>
      store.remove(z.string().uuid().parse(value))
    )
  )

  handle('scheduler:history', value =>
    execute(() =>
      store.history(z.string().uuid().parse(value))
    )
  )
}
