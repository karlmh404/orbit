import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  registerSchedulerIpc,
} from '../src/main/scheduler/ipc'

import {
  openScheduler,
} from '../src/main/scheduler/store'

import type {
  CampaignInput,
  SchedulerReply,
  Campaign,
  SchedulerState,
} from '../src/shared/scheduler'

const input: CampaignInput = {
  name: 'Research campaign',
  target: 'Software engineering internship',
  location: 'Paris',
  startDate: 'February 2027',
  duration: '6 months',
  model: 'test-model',
  interval: 'daily',
  enabled: false,
  actions: 40,
  minutes: 8,
}

describe('Campaign management IPC', () => {
  let root: string
  let db: ReturnType<typeof openScheduler>

  const handlers = new Map<
    string,
    (value: unknown) => unknown
  >()

  function call<T>(
    channel: string,
    value?: unknown,
  ): SchedulerReply<T> {
    return handlers.get(channel)!(value)
      as SchedulerReply<T>
  }

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-scheduler-ipc-')
    )

    db = openScheduler(root)

    handlers.clear()

    registerSchedulerIpc((channel, run) => {
      handlers.set(channel, run)
    }, db)
  })

  afterEach(() => {
    db.close()

    rmSync(root, {
      recursive: true,
      force: true,
    })
  })

  it('creates a campaign', () => {
    const result = call<Campaign>(
      'scheduler:save', input,
    )

    expect(result.ok).toBe(true)
    expect(db.list()).toHaveLength(1)
  })

  it('returns campaign state', () => {
    db.save(input)

    const result = call<SchedulerState>(
      'scheduler:state'
    )

    expect(result.ok).toBe(true)

    if (result.ok) {
      expect(result.value.campaigns)
        .toHaveLength(1)

      expect(result.value.active).toBeNull()
    }
  })

  it('rejects invalid execution budgets', () => {
    expect(call('scheduler:save', {
      ...input,
      actions: 500,
    }).ok).toBe(false)
  })

  it('rejects unexpected configuration properties', () => {
    expect(call('scheduler:save', {
      ...input,
      submitApplications: true,
    }).ok).toBe(false)
  })

  it('enables a disabled campaign', () => {
    const campaign = db.save(input)

    const result = call<Campaign>(
      'scheduler:set-enabled',
      {
        id: campaign.id,
        enabled: true,
      },
    )

    expect(result.ok).toBe(true)

    expect(db.get(campaign.id)?.enabled)
      .toBe(true)
  })

  it('disables an enabled campaign', () => {
    const campaign = db.save({
      ...input,
      enabled: true,
    })

    call('scheduler:set-enabled', {
      id: campaign.id,
      enabled: false,
    })

    expect(db.get(campaign.id)?.enabled)
      .toBe(false)
  })

  it('rejects invalid campaign identifiers', () => {
    expect(call(
      'scheduler:remove',
      'invalid-id',
    ).ok).toBe(false)
  })

  it('returns execution history', () => {
    const campaign = db.save(input)

    const result = call(
      'scheduler:history',
      campaign.id,
    )

    expect(result).toEqual({
      ok: true,
      value: [],
    })
  })

  it('prevents editing an active campaign', () => {
    const campaign = db.save({
      ...input,
      enabled: true,
    }, 1000)

    db.claim(campaign.id, campaign.nextRunAt)

    const result = call('scheduler:save', {
      ...input,
      id: campaign.id,
      name: 'Changed',
    })

    expect(result.ok).toBe(false)
  })

  it('prevents deleting an active campaign', () => {
    const campaign = db.save({
      ...input,
      enabled: true,
    }, 1000)

    db.claim(campaign.id, campaign.nextRunAt)

    expect(call(
      'scheduler:remove', campaign.id,
    )).toEqual({
      ok: true,
      value: false,
    })
  })

  it('deletes an inactive campaign', () => {
    const campaign = db.save(input)

    expect(call(
      'scheduler:remove', campaign.id,
    )).toEqual({
      ok: true,
      value: true,
    })

    expect(db.list()).toEqual([])
  })
})
