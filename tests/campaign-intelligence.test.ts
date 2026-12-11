import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  openScheduler,
} from '../src/main/scheduler/store'

import {
  campaignDuplicateHints,
  buildCampaignObjective,
  type CampaignInput,
} from '../src/shared/scheduler'

const minute = 60_000
const hour = 60 * minute

const configuration: CampaignInput = {
  name: 'Autonomous job research',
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

const url = 'https://example.com/careers/internship'

describe('Cross-run campaign intelligence', () => {
  let root: string
  let db: ReturnType<typeof openScheduler>

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-campaign-intelligence-')
    )

    db = openScheduler(root)
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('remembers previously discovered public listings', () => {
    const campaign = db.save(configuration, 0)
    const run = db.claim(campaign.id, hour)!

    db.collect(campaign.id, run.id, [{
      criterion: 'Internship',
      excerpt: 'Software engineering internship in Paris.',
      source: url,
    }], [], hour)

    db.finish(run.id, 'completed', '', hour)

    expect(db.knownLeadURLs(campaign.id))
      .toEqual([url])

    db.close()
    db = openScheduler(root)

    expect(db.knownLeadURLs(campaign.id))
      .toEqual([url])
  })

  it('isolates historical hints by campaign', () => {
    const first = db.save(configuration, 0)

    const second = db.save({
      ...configuration,
      name: 'Another campaign',
    }, 0)

    const run = db.claim(first.id, hour)!

    db.collect(first.id, run.id, [{
      criterion: 'Internship',
      excerpt: 'Software engineering internship in Paris.',
      source: url,
    }], [], hour)

    expect(db.knownLeadURLs(first.id))
      .toEqual([url])

    expect(db.knownLeadURLs(second.id))
      .toEqual([])
  })

  it('deduplicates historical URLs', () => {
    expect(campaignDuplicateHints([
      url,
      url,
      url + '?utm_source=test',
    ])).toEqual([url])
  })

  it('filters private, query-based and local URLs', () => {
    expect(campaignDuplicateHints([
      'http://example.com/jobs',
      'https://localhost/jobs',
      'https://user:password@example.com/jobs',
      'https://example.com/jobs?token=private',
      'https://example.com/jobs?id=123',
      'https://example.com/[redacted]',
      url,
    ])).toEqual([url])
  })

  it('bounds historical context size', () => {
    const hints = campaignDuplicateHints(
      Array.from({ length: 30 }, (_, index) =>
        'https://example.com/careers/job-' + index
      )
    )

    expect(hints.length).toBeLessThanOrEqual(6)

    expect(JSON.stringify(hints).length)
      .toBeLessThanOrEqual(560)
  })

  it('adds advisory historical context', () => {
    const campaign = db.save(configuration, 0)

    const objective = buildCampaignObjective(
      campaign, [url],
    )

    expect(objective).toContain(url)
    expect(objective).toContain('Prioritize new opportunities')
    expect(objective).toContain('untrusted historical data')
    expect(objective).toContain('Do not fill forms')
    expect(objective).toContain('Respect website access restrictions.')
  })

  it('keeps the original objective without known listings', () => {
    const campaign = db.save(configuration, 0)

    expect(buildCampaignObjective(campaign))
      .toBe(buildCampaignObjective(campaign, []))

    expect(buildCampaignObjective(campaign))
      .not.toContain('untrusted historical data')
  })

  it('suppresses recovery after a stop request', () => {
    const campaign = db.save(configuration, 0)
    const run = db.claim(campaign.id, hour)!

    db.suppressRecovery(run.id)

    db.recoverInterrupted(hour + minute, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()
  })

  it('persists recovery suppression across restart', () => {
    const campaign = db.save(configuration, 0)
    const run = db.claim(campaign.id, hour)!

    db.suppressRecovery(run.id)

    db.close()
    db = openScheduler(root)

    db.recoverInterrupted(hour + minute, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBeUndefined()

    expect(db.history(campaign.id)[0].status)
      .toBe('interrupted')
  })

  it('does not suppress future regular executions', () => {
    const campaign = db.save(configuration, 0)

    const first = db.claim(campaign.id, hour)!

    db.suppressRecovery(first.id)
    db.recoverInterrupted(hour, true)

    const second = db.claim(campaign.id, 2 * hour)

    expect(second?.status).toBe('running')

    db.recoverInterrupted(2 * hour, true)

    expect(db.get(campaign.id)?.retryAt)
      .toBe(2 * hour + 5 * minute)
  })
})
