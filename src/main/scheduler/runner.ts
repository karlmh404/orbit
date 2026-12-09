import {
  terminalRun,
  type AgentRun,
  type AgentReply,
} from '../../shared/agent'

import {
  buildCampaignObjective,
} from '../../shared/scheduler'

import type { StartInput } from '../agent/protocol'

import {
  openScheduler,
} from './store'

export interface SchedulerAgent {
  snapshot(): AgentRun | null

  start(
    input: StartInput,
    options: { scheduledResearch: true },
  ): AgentReply

  command(
    id: string,
    command: 'stop',
  ): AgentReply
}

export interface SchedulerDependencies {
  root: string
  agent: SchedulerAgent
  available(model: string): boolean
  now?: () => number
  intervalMs?: number
}

export function createScheduler(
  dependencies: SchedulerDependencies,
) {
  const db = openScheduler(dependencies.root)

  const now = dependencies.now ?? Date.now

  let disposed = false
  let ticking = false
  let timer: ReturnType<typeof setInterval> | undefined

  db.recoverInterrupted(now())

  function reconcile() {
    const active = db.active()

    if (!active) return

    if (!active.agentRunId) {
      db.finish(
        active.id,
        'interrupted',
        'No agent execution was linked.',
        now(),
      )
      return
    }

    const task = dependencies.agent.snapshot()

    if (!task || task.id !== active.agentRunId) {
      db.finish(
        active.id,
        'interrupted',
        'The linked agent task is no longer available.',
        now(),
      )
      return
    }

    if (terminalRun(task.status)) {
      const status =
        task.status === 'completed' ? 'completed' :
        task.status === 'partial' ? 'partial' :
        task.status === 'cancelled' ? 'cancelled' :
        'failed'

      db.finish(
        active.id,
        status,
        task.result ?? '',
        now(),
      )

      return
    }

    // Never wait indefinitely for unattended sign-in,
    // a CAPTCHA, or another user intervention.
    if (
      task.status === 'paused' ||
      task.status === 'awaiting_approval'
    ) {
      dependencies.agent.command(task.id, 'stop')
    }
  }

  function tick() {
    if (disposed || ticking) return

    ticking = true

    try {
      reconcile()

      if (db.active()) return

      const existing = dependencies.agent.snapshot()

      if (
        existing &&
        !terminalRun(existing.status)
      ) return

      const campaign = db.due(now()).find(item =>
        dependencies.available(item.model)
      )

      if (!campaign) return

      const claimed = db.claim(campaign.id, now())

      if (!claimed) return

      try {
        const result = dependencies.agent.start({
          objective: buildCampaignObjective(campaign),
          model: campaign.model,
          allowedHosts: [],
          budgets: {
            actions: campaign.actions,
            minutes: campaign.minutes,
            recoveries: 2,
          },
        }, {
          scheduledResearch: true,
        })

        if (!result.ok || !result.id) {
          db.finish(
            claimed.id,
            'failed',
            'The scheduled agent could not start.',
            now(),
          )
          return
        }

        if (!db.linkAgent(claimed.id, result.id)) {
          dependencies.agent.command(
            result.id, 'stop',
          )

          db.finish(
            claimed.id,
            'failed',
            'Could not link the scheduled execution.',
            now(),
          )

          return
        }

        reconcile()
      } catch {
        db.finish(
          claimed.id,
          'failed',
          'Scheduled research could not start.',
          now(),
        )
      }
    } finally {
      ticking = false
    }
  }

  function safeTick() {
    try {
      tick()
    } catch {
      // A damaged scheduler must not crash the browser.
      console.error('Orbit scheduler could not process its queue.')
    }
  }

  function start() {
    if (disposed || timer) return

    timer = setInterval(
      safeTick,
      Math.max(
        15_000,
        dependencies.intervalMs ?? 30_000,
      ),
    )

    timer.unref()

    safeTick()
  }

  function dispose() {
    if (disposed) return

    disposed = true

    if (timer) clearInterval(timer)

    timer = undefined

    try {
      const active = db.active()

      if (active) {
        const task = dependencies.agent.snapshot()

        if (
          task &&
          task.id === active.agentRunId &&
          !terminalRun(task.status)
        ) {
          dependencies.agent.command(
            task.id, 'stop',
          )
        }

        reconcile()

        if (db.active()) {
          db.recoverInterrupted(now())
        }
      }
    } finally {
      db.close()
    }
  }

  return {
    store: db,
    start,
    tick,
    reconcile,
    dispose,
  }
}
