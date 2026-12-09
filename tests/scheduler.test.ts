import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import {
  openScheduler,
} from '../src/main/scheduler/store'

import {
  nextCampaignTime,
  buildCampaignObjective,
  intervalMilliseconds,
  type CampaignInput,
} from '../src/shared/scheduler'

const now = 1800000000000
const hour = intervalMilliseconds.hourly

const input: CampaignInput = {
  name: 'Software engineering research',
  target: 'Software engineering internship',
  location: 'Paris',
  startDate: 'February 2027',
  duration: '6 months',
  model: 'test-model',
  interval: 'hourly',
  enabled: true,
  actions: 40,
  minutes: 8,
}

describe('Persistent campaign scheduler', () => {
  let root: string
  let db: ReturnType<typeof openScheduler>

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-scheduler-')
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

  it('creates a persistent campaign', () => {
    const campaign = db.save(input, now)

    expect(campaign.nextRunAt).toBe(now + hour)
    expect(db.get(campaign.id)).toEqual(campaign)
  })

  it('persists schedules across restarts', () => {
    const campaign = db.save(input, now)

    db.close()
    db = openScheduler(root)

    expect(db.get(campaign.id)).toEqual(campaign)
  })

  it('returns only due campaigns', () => {
    const campaign = db.save(input, now)

    expect(db.due(now)).toEqual([])
    expect(db.due(now + hour)[0]?.id)
      .toBe(campaign.id)
  })

  it('ignores disabled campaigns', () => {
    db.save({
      ...input,
      enabled: false,
    }, now)

    expect(db.due(now + hour * 10))
      .toEqual([])
  })

  it('rejects premature claims', () => {
    const campaign = db.save(input, now)

    expect(db.claim(campaign.id, now))
      .toBeUndefined()
  })

  it('claims a due campaign exactly once', () => {
    const campaign = db.save(input, now)

    const run = db.claim(
      campaign.id, now + hour,
    )

    expect(run?.status).toBe('running')

    expect(db.claim(campaign.id, now + hour))
      .toBeUndefined()
  })

  it('allows only one active scheduled run', () => {
    const first = db.save(input, now)
    const second = db.save({
      ...input,
      name: 'Another campaign',
    }, now)

    expect(db.claim(first.id, now + hour))
      .toBeDefined()

    expect(db.claim(second.id, now + hour))
      .toBeUndefined()
  })

  it('advances the schedule after a claim', () => {
    const campaign = db.save(input, now)

    db.claim(campaign.id, now + hour)

    expect(db.get(campaign.id)?.nextRunAt)
      .toBe(now + hour * 2)
  })

  it('skips missed intervals without replaying them', () => {
    const campaign = db.save(input, now)

    const late = now + hour * 10 + 500

    expect(db.claim(campaign.id, late))
      .toBeDefined()

    expect(db.get(campaign.id)?.nextRunAt)
      .toBe(now + hour * 11)

    expect(db.due(late)).toEqual([])
  })

  it('links the real agent execution ID', () => {
    const campaign = db.save(input, now)
    const run = db.claim(
      campaign.id, now + hour,
    )!

    const agentId = randomUUID()

    expect(db.linkAgent(run.id, agentId))
      .toBe(true)

    expect(db.active()?.agentRunId)
      .toBe(agentId)

    expect(db.linkAgent(run.id, randomUUID()))
      .toBe(false)
  })

  it('records completed runs', () => {
    const campaign = db.save(input, now)
    const run = db.claim(
      campaign.id, now + hour,
    )!

    expect(db.finish(
      run.id,
      'completed',
      'Research completed.',
      now + hour + 5000,
    )).toBe(true)

    expect(db.active()).toBeUndefined()

    expect(db.history(campaign.id)[0]?.status)
      .toBe('completed')
  })

  it('does not finish a terminal run twice', () => {
    const campaign = db.save(input, now)
    const run = db.claim(
      campaign.id, now + hour,
    )!

    db.finish(run.id, 'completed')

    expect(db.finish(run.id, 'failed'))
      .toBe(false)
  })

  it('recovers interrupted runs after restart', () => {
    const campaign = db.save(input, now)

    db.claim(campaign.id, now + hour)

    db.close()
    db = openScheduler(root)

    expect(db.recoverInterrupted(now + hour + 1000))
      .toBe(1)

    expect(db.active()).toBeUndefined()

    expect(db.history(campaign.id)[0]?.status)
      .toBe('interrupted')
  })

  it('preserves the next scheduled time on rename', () => {
    const campaign = db.save(input, now)

    const updated = db.save({
      ...input,
      id: campaign.id,
      name: 'Updated campaign',
    }, now + 1000)

    expect(updated.nextRunAt)
      .toBe(campaign.nextRunAt)
  })

  it('recalculates the schedule when frequency changes', () => {
    const campaign = db.save(input, now)

    const updated = db.save({
      ...input,
      id: campaign.id,
      interval: 'daily',
    }, now)

    expect(updated.nextRunAt)
      .toBe(now + intervalMilliseconds.daily)
  })

  it('protects active campaigns from deletion', () => {
    const campaign = db.save(input, now)

    const run = db.claim(
      campaign.id, now + hour,
    )!

    expect(db.remove(campaign.id)).toBe(false)

    db.finish(run.id, 'cancelled')

    expect(db.remove(campaign.id)).toBe(true)
  })

  it('validates execution budgets', () => {
    expect(() => db.save({
      ...input,
      actions: 1000,
    }, now)).toThrow()
  })

  it('preserves future schedule times', () => {
    expect(nextCampaignTime(
      now + hour, now, 'hourly',
    )).toBe(now + hour)
  })

  it('builds a research-only campaign objective', () => {
    const campaign = db.save(input, now)

    const objective =
      buildCampaignObjective(campaign)

    expect(objective).toContain(input.target)
    expect(objective).toContain(input.location)
    expect(objective).toContain('read-only')
    expect(objective).toContain(
      'submit applications'
    )
  })
})
