import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  canonicalLeadURL,
  collectResearchLeads,
} from '../src/shared/campaign-results'

import {
  openScheduler,
} from '../src/main/scheduler/store'

import type {
  CampaignInput,
} from '../src/shared/scheduler'

const now = 1800000000000

const campaignInput: CampaignInput = {
  name: 'Engineering research',
  target: 'Software engineering internship',
  location: 'Paris',
  startDate: 'February 2027',
  duration: '6 months',
  model: 'test-model',
  interval: 'daily',
  enabled: true,
  actions: 40,
  minutes: 8,
}

const url = 'https://careers.example.com/jobs/123'

const evidence = [{
  source: url,
  criterion: 'Position',
  excerpt: 'Software engineering internship in Paris.',
}]

describe('Campaign result collection', () => {
  let root: string
  let db: ReturnType<typeof openScheduler>

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-results-')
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

  function execution() {
    const campaign = db.save(campaignInput, now)

    const run = db.claim(
      campaign.id,
      campaign.nextRunAt,
    )!

    return { campaign, run }
  }

  it('canonicalizes tracking parameters', () => {
    expect(canonicalLeadURL(
      url + '?utm_source=test#details'
    )).toBe(url)
  })

  it('rejects private URL parameters', () => {
    expect(canonicalLeadURL(
      url + '?token=private'
    )).toBeUndefined()
  })

  it('rejects non-HTTPS sources', () => {
    expect(canonicalLeadURL(
      'http://example.com/job'
    )).toBeUndefined()
  })

  it('rejects search result pages', () => {
    expect(canonicalLeadURL(
      'https://www.google.com/search?q=jobs'
    )).toBeUndefined()
  })

  it('rejects generic homepages', () => {
    expect(canonicalLeadURL(
      'https://example.com/'
    )).toBeUndefined()
  })

  it('groups evidence from the same source', () => {
    const result = collectResearchLeads([
      ...evidence,
      {
        source: url + '?utm_source=test',
        criterion: 'Location',
        excerpt: 'Position located in Paris.',
      },
    ])

    expect(result).toHaveLength(1)
    expect(result[0]?.evidence).toHaveLength(2)
  })

  it('deduplicates identical evidence', () => {
    expect(
      collectResearchLeads([
        ...evidence,
        ...evidence,
      ])[0]?.evidence
    ).toHaveLength(1)
  })

  it('omits email addresses from saved evidence', () => {
    const result = collectResearchLeads([{
      ...evidence[0],
      excerpt: 'Contact person@example.com for details.',
    }])

    expect(result[0]?.evidence[0])
      .not.toContain('person@example.com')
  })

  it('saves discovered leads', () => {
    const { campaign, run } = execution()

    expect(db.collect(
      campaign.id, run.id, evidence,
    ).discovered).toBe(1)

    expect(db.leads()).toHaveLength(1)
    expect(db.leads()[0]?.status).toBe('new')
  })

  it('skips already collected leads', () => {
    const { campaign, run } = execution()

    db.collect(campaign.id, run.id, evidence)

    const second = db.collect(
      campaign.id, run.id, evidence,
    )

    expect(second.discovered).toBe(0)
    expect(second.duplicates).toBe(1)
    expect(db.leads()).toHaveLength(1)
  })

  it('skips opportunities already in Applications', () => {
    const { campaign, run } = execution()

    const result = db.collect(
      campaign.id,
      run.id,
      evidence,
      [url + '?utm_source=test'],
    )

    expect(result.duplicates).toBe(1)
    expect(db.leads()).toEqual([])
  })

  it('persists leads across restarts', () => {
    const { campaign, run } = execution()

    db.collect(campaign.id, run.id, evidence)

    db.close()
    db = openScheduler(root)

    expect(db.leads()[0]?.url).toBe(url)
  })

  it('records reviewed leads', () => {
    const { campaign, run } = execution()

    db.collect(campaign.id, run.id, evidence)

    const lead = db.leads()[0]!

    expect(db.reviewLead(
      lead.id, 'reviewed'
    )).toBe(true)

    expect(db.leads()[0]?.status)
      .toBe('reviewed')
  })

  it('records dismissed leads', () => {
    const { campaign, run } = execution()

    db.collect(campaign.id, run.id, evidence)

    const lead = db.leads()[0]!

    expect(db.reviewLead(
      lead.id, 'dismissed'
    )).toBe(true)

    expect(db.leads()[0]?.status)
      .toBe('dismissed')
  })

  it('does not re-review a processed lead', () => {
    const { campaign, run } = execution()

    db.collect(campaign.id, run.id, evidence)

    const lead = db.leads()[0]!

    db.reviewLead(lead.id, 'reviewed')

    expect(db.reviewLead(
      lead.id, 'dismissed'
    )).toBe(false)
  })

  it('makes an enabled campaign immediately due', () => {
    const campaign = db.save(campaignInput, now)

    expect(db.runNow(campaign.id, now)).toBe(true)

    expect(db.due(now)[0]?.id)
      .toBe(campaign.id)
  })

  it('does not run disabled campaigns', () => {
    const campaign = db.save({
      ...campaignInput,
      enabled: false,
    }, now)

    expect(db.runNow(campaign.id, now))
      .toBe(false)
  })

  it('rejects a second launch while running', () => {
    execution()

    const second = db.save(campaignInput, now)

    expect(db.runNow(second.id, now))
      .toBe(false)
  })
})
