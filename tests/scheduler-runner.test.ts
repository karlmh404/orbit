import {
  describe, it, expect, beforeEach,
  afterEach, vi,
} from 'vitest'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import {
  createScheduler,
} from '../src/main/scheduler/runner'

import type {
  AgentRun,
  AgentReply,
} from '../src/shared/agent'

import type {
  StartInput,
} from '../src/main/agent/protocol'

import type {
  CampaignInput,
} from '../src/shared/scheduler'

const hour = 3600000
const initialTime = 1800000000000

const input: CampaignInput = {
  name: 'Research campaign',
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

describe('Automatic campaign execution', () => {
  let root: string
  let now: number
  let task: AgentRun | null
  let scheduler: ReturnType<typeof createScheduler>

  const available = vi.fn(
    (_model: string) => true
  )

  const start = vi.fn((
    request: StartInput,
    _options: { scheduledResearch: true },
  ): AgentReply => {
    const id = randomUUID()

    task = {
      id,
      status: 'running',
      objective: request.objective,
      model: request.model,
      budgets: request.budgets,
      startedAt: now,
      verified: 0,
      actions: 0,
      modelRequests: 0,
      failures: 0,
      recoveries: 0,
      plan: [],
      criteria: [],
      events: [],
      evidence: [],
    }

    return { ok: true, id }
  })

  const stop = vi.fn((
    _id: string,
    _command: 'stop',
  ): AgentReply => {
    if (task) task.status = 'cancelled'

    return { ok: true }
  })

  beforeEach(() => {
    root = mkdtempSync(
      join(tmpdir(), 'orbit-runner-')
    )

    now = initialTime
    task = null

    vi.clearAllMocks()

    available.mockReturnValue(true)

    scheduler = createScheduler({
      root,
      now: () => now,
      available,
      agent: {
        snapshot: () => task,
        start,
        command: stop,
      },
    })
  })

  afterEach(() => {
    scheduler.dispose()

    rmSync(root, {
      recursive: true,
      force: true,
    })
  })

  it('does not execute a future campaign', () => {
    scheduler.store.save(input, now)

    scheduler.tick()

    expect(start).not.toHaveBeenCalled()
  })

  it('starts a due research campaign', () => {
    scheduler.store.save(input, now)

    now += hour

    scheduler.tick()

    expect(start).toHaveBeenCalledTimes(1)

    expect(start.mock.calls[0]?.[1]).toEqual({
      scheduledResearch: true,
    })

    expect(
      scheduler.store.active()?.agentRunId
    ).toBe(task?.id)
  })

  it('does not launch overlapping campaigns', () => {
    scheduler.store.save(input, now)

    scheduler.store.save({
      ...input,
      name: 'Second campaign',
    }, now)

    now += hour

    scheduler.tick()
    scheduler.tick()

    expect(start).toHaveBeenCalledTimes(1)
  })

  it('does not run while ChatGPT is unavailable', () => {
    const campaign = scheduler.store.save(
      input, now,
    )

    now += hour

    available.mockReturnValue(false)

    scheduler.tick()

    expect(start).not.toHaveBeenCalled()

    expect(scheduler.store.due(now)[0]?.id)
      .toBe(campaign.id)
  })

  it('does not interrupt a manually paused task', () => {
    scheduler.store.save(input, now)

    start({
      objective: 'Manual task',
      model: input.model,
      allowedHosts: [],
      budgets: {
        actions: 20,
        minutes: 5,
        recoveries: 1,
      },
    }, {
      scheduledResearch: true,
    })

    task!.status = 'paused'

    start.mockClear()

    now += hour

    scheduler.tick()

    expect(start).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })

  it('records completed scheduled executions', () => {
    const campaign = scheduler.store.save(
      input, now,
    )

    now += hour

    scheduler.tick()

    task!.status = 'completed'
    task!.result = 'Verified research completed.'

    scheduler.tick()

    const history =
      scheduler.store.history(campaign.id)

    expect(history[0]?.status)
      .toBe('completed')

    expect(history[0]?.result)
      .toBe('Verified research completed.')
  })

  it('stops scheduled tasks needing manual intervention', () => {
    const campaign = scheduler.store.save(
      input, now,
    )

    now += hour

    scheduler.tick()

    task!.status = 'paused'

    scheduler.tick()

    expect(stop).toHaveBeenCalledWith(
      task!.id, 'stop',
    )

    scheduler.tick()

    expect(
      scheduler.store.history(campaign.id)[0]?.status
    ).toBe('cancelled')
  })

  it('preserves partial research outcomes', () => {
    const campaign = scheduler.store.save(
      input, now,
    )

    now += hour

    scheduler.tick()

    task!.status = 'partial'

    scheduler.tick()

    expect(
      scheduler.store.history(campaign.id)[0]?.status
    ).toBe('partial')
  })

  it('does not automatically retry failed starts', () => {
    const campaign = scheduler.store.save(
      input, now,
    )

    now += hour

    start.mockReturnValueOnce({
      ok: false,
      message: 'Unavailable',
    })

    scheduler.tick()
    scheduler.tick()

    expect(start).toHaveBeenCalledTimes(1)

    expect(
      scheduler.store.history(campaign.id)[0]?.status
    ).toBe('failed')
  })

  it('skips missed recurring executions', () => {
    scheduler.store.save(input, now)

    now += hour * 10

    scheduler.tick()

    task!.status = 'completed'

    scheduler.tick()

    expect(start).toHaveBeenCalledTimes(1)
  })

  it('stops its own execution on shutdown', () => {
    scheduler.store.save(input, now)

    now += hour

    scheduler.tick()

    scheduler.dispose()

    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('does not execute disabled campaigns', () => {
    scheduler.store.save({
      ...input,
      enabled: false,
    }, now)

    now += hour

    scheduler.tick()

    expect(start).not.toHaveBeenCalled()
  })
})
