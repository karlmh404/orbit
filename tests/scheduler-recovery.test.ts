import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import {
  mkdtempSync,
  rmSync,
} from 'node:fs'

import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  openScheduler,
} from '../src/main/scheduler/store'

import type {
  CampaignInput,
} from '../src/shared/scheduler'

const minute = 60_000
const hour = 60 * minute

const configuration: CampaignInput = {
  name: 'Research recovery',
  target: 'Software engineering internships',
  location: 'Paris',
  startDate: 'February 2027',
  duration: '6 months',
  model: 'auto:free',
  interval: 'hourly',
  enabled: true,
  actions: 30,
  minutes: 5,
  retryInterruptedResearch: true,
}

describe('Persistent scheduler recovery', () => {
  let root: string
  let db: ReturnType<typeof openScheduler>

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-recovery-')
    )

    db = openScheduler(root)
  })

  afterEach(() => {
    db.close()

    rmSync(root, {
      recursive: true,
      force: true,
    })
  })

  it('schedules a recovery without changing regular cadence', () => {
    const campaign = db.save(configuration, 0)
    const run = db.claim(campaign.id, hour)!

    expect(run.status).toBe('running')

    expect(
      db.recoverInterrupted(hour + minute, true)
    ).toBe(1)

    const recovered = db.get(campaign.id)!

    expect(recovered.nextRunAt).toBe(2 * hour)
    expect(recovered.retryAt).toBe(hour + 6 * minute)
    expect(recovered.retryAttempts).toBe(1)

    expect(db.history(campaign.id)[0].status)
      .toBe('interrupted')

    expect(db.due(hour + 5 * minute)).toEqual([])
    expect(db.due(hour + 6 * minute))
      .toHaveLength(1)
  })

  it('persists pending retries across database reopening', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour + minute, true)

    db.close()
    db = openScheduler(root)

    expect(db.get(campaign.id)?.retryAt)
      .toBe(hour + 6 * minute)

    const resumed = db.claim(
      campaign.id,
      hour + 6 * minute,
    )

    expect(resumed?.status).toBe('running')

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()

    expect(db.get(campaign.id)?.nextRunAt)
      .toBe(2 * hour)
  })

  it('allows at most two recovery attempts per regular cycle', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour, true)

    db.claim(campaign.id, hour + 5 * minute)
    db.recoverInterrupted(hour + 5 * minute, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBe(hour + 20 * minute)

    expect(db.get(campaign.id)?.retryAttempts)
      .toBe(2)

    db.claim(campaign.id, hour + 20 * minute)
    db.recoverInterrupted(hour + 20 * minute, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()

    expect(db.due(hour + 45 * minute))
      .toEqual([])
  })

  it('resets recovery attempts on a new regular cycle', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour, true)

    const normal = db.claim(campaign.id, 2 * hour)

    expect(normal?.status).toBe('running')
    expect(db.get(campaign.id)?.retryAttempts)
      .toBeUndefined()

    db.recoverInterrupted(2 * hour, true)

    expect(db.get(campaign.id)?.retryAttempts)
      .toBe(1)
  })

  it('preserves the next regular run when recovery is too late', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(2 * hour - minute, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()

    expect(db.get(campaign.id)?.nextRunAt)
      .toBe(2 * hour)
  })

  it('does not retry campaigns without explicit opt-in', () => {
    const campaign = db.save({
      ...configuration,
      retryInterruptedResearch: undefined,
    }, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()
  })

  it('does not retry after graceful shutdown', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)

    db.recoverInterrupted(hour, false)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()
  })

  it('does not retry cancelled or completed executions', () => {
    const campaign = db.save(configuration, 0)

    for (const [index, status] of [
      'cancelled',
      'completed',
      'failed',
    ].entries()) {
      const now = (index + 1) * hour

      const run = db.claim(campaign.id, now)!

      db.finish(
        run.id,
        status as 'cancelled' | 'completed' | 'failed',
        '',
        now,
      )

      expect(db.recoverInterrupted(now, true))
        .toBe(0)

      expect(db.get(campaign.id)?.retryAt)
        .toBeUndefined()
    }
  })

  it('invalidates pending recovery when a campaign is edited', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour, true)

    db.save({
      ...configuration,
      id: campaign.id,
      target: 'Backend engineering internships',
    }, hour + minute)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()
  })

  it('does not launch recovery for a disabled campaign', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour, true)

    db.save({
      ...configuration,
      id: campaign.id,
      enabled: false,
    }, hour + minute)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()

    expect(db.due(hour + 10 * minute))
      .toEqual([])
  })

  it('resets the retry cycle for an explicit Run Now', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)
    db.recoverInterrupted(hour, true)

    expect(
      db.runNow(campaign.id, hour + minute)
    ).toBe(true)

    expect(db.get(campaign.id)?.retryAttempts)
      .toBeUndefined()

    expect(db.claim(campaign.id, hour + minute)?.status)
      .toBe('running')
  })

  it('does not duplicate a pending recovery on repeated startup', () => {
    const campaign = db.save(configuration, 0)

    db.claim(campaign.id, hour)

    expect(db.recoverInterrupted(hour, true))
      .toBe(1)

    expect(db.recoverInterrupted(hour + minute, true))
      .toBe(0)

    expect(db.get(campaign.id)?.retryAttempts)
      .toBe(1)

    expect(db.get(campaign.id)?.retryAt)
      .toBe(hour + 5 * minute)
  })
})
