import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import {
  campaignInputSchema,
  intervalMilliseconds,
  nextCampaignTime,
  type Campaign,
  type CampaignInput,
  type CampaignRun,
  type CampaignRunStatus,
} from '../../shared/scheduler'

const idSchema = z.string().uuid()

const finalStatusSchema = z.enum([
  'completed',
  'partial',
  'failed',
  'interrupted',
  'cancelled',
])

const timestampSchema =
  z.number().int().nonnegative().safe()

export function openScheduler(root: string) {
  const directory = join(root, 'scheduler')

  mkdirSync(directory, {
    recursive: true,
    mode: 0o700,
  })

  chmodSync(directory, 0o700)

  const path = join(directory, 'scheduler.sqlite')
  const db = new DatabaseSync(path)

  chmodSync(path, 0o600)

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS campaigns (
      id TEXT PRIMARY KEY,
      configuration TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      next_run_at INTEGER NOT NULL,
      last_run_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS campaigns_due
      ON campaigns(enabled, next_run_at);

    CREATE TABLE IF NOT EXISTS campaign_runs (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL
        REFERENCES campaigns(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      status TEXT NOT NULL,
      agent_run_id TEXT,
      result TEXT
    );

    CREATE INDEX IF NOT EXISTS campaign_runs_history
      ON campaign_runs(campaign_id, started_at);

    CREATE UNIQUE INDEX IF NOT EXISTS scheduler_single_run
      ON campaign_runs(status)
      WHERE status = 'running';
  `)

  function project(
    row: Record<string, unknown>,
  ): Campaign {
    const configuration = campaignInputSchema.parse(
      JSON.parse(String(row.configuration))
    )

    return {
      ...configuration,
      id: String(row.id),
      enabled: Number(row.enabled) === 1,
      nextRunAt: Number(row.next_run_at),
      lastRunAt: row.last_run_at == null
        ? undefined
        : Number(row.last_run_at),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }
  }

  function projectRun(
    row: Record<string, unknown>,
  ): CampaignRun {
    return {
      id: String(row.id),
      campaignId: String(row.campaign_id),
      startedAt: Number(row.started_at),
      endedAt: row.ended_at == null
        ? undefined
        : Number(row.ended_at),
      status: String(row.status) as CampaignRunStatus,
      agentRunId: row.agent_run_id == null
        ? undefined
        : String(row.agent_run_id),
      result: row.result == null
        ? undefined
        : String(row.result),
    }
  }

  function get(id: string): Campaign | undefined {
    const row = db.prepare(`
      SELECT * FROM campaigns WHERE id = ?
    `).get(idSchema.parse(id))

    return row ? project(row) : undefined
  }

  function list(): Campaign[] {
    return db.prepare(`
      SELECT * FROM campaigns
      ORDER BY created_at DESC
    `).all().map(project)
  }

  function save(
    raw: CampaignInput,
    now = Date.now(),
  ): Campaign {
    const input = campaignInputSchema.parse(raw)
    timestampSchema.parse(now)

    const id = input.id ?? randomUUID()
    const previous = input.id ? get(id) : undefined

    if (input.id && !previous) {
      throw new Error('Campaign not found.')
    }

    const configuration = JSON.stringify(input)

    let next = now + intervalMilliseconds[input.interval]

    if (
      previous &&
      previous.interval === input.interval &&
      previous.enabled === input.enabled
    ) {
      next = previous.nextRunAt
    }

    db.prepare(`
      INSERT INTO campaigns (
        id, configuration, enabled,
        next_run_at, last_run_at,
        created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        configuration = excluded.configuration,
        enabled = excluded.enabled,
        next_run_at = excluded.next_run_at,
        updated_at = MAX(
          campaigns.updated_at + 1,
          excluded.updated_at
        )
    `).run(
      id,
      configuration,
      Number(input.enabled),
      next,
      previous?.lastRunAt ?? null,
      previous?.createdAt ?? now,
      now,
    )

    return get(id)!
  }

  function due(now = Date.now()): Campaign[] {
    timestampSchema.parse(now)

    return db.prepare(`
      SELECT * FROM campaigns
      WHERE enabled = 1 AND next_run_at <= ?
      ORDER BY next_run_at ASC
    `).all(now).map(project)
  }

  function active(): CampaignRun | undefined {
    const row = db.prepare(`
      SELECT * FROM campaign_runs
      WHERE status = 'running'
      LIMIT 1
    `).get()

    return row ? projectRun(row) : undefined
  }

  function claim(
    id: string,
    now = Date.now(),
  ): CampaignRun | undefined {
    idSchema.parse(id)
    timestampSchema.parse(now)

    db.exec('BEGIN IMMEDIATE')

    try {
      const campaign = get(id)

      if (
        !campaign ||
        !campaign.enabled ||
        campaign.nextRunAt > now ||
        active()
      ) {
        db.exec('COMMIT')
        return undefined
      }

      const runId = randomUUID()

      const next = nextCampaignTime(
        campaign.nextRunAt,
        now,
        campaign.interval,
      )

      db.prepare(`
        INSERT INTO campaign_runs (
          id, campaign_id, started_at, status
        )
        VALUES (?, ?, ?, 'running')
      `).run(runId, campaign.id, now)

      db.prepare(`
        UPDATE campaigns
        SET next_run_at = ?, last_run_at = ?
        WHERE id = ?
      `).run(next, now, campaign.id)

      db.exec('COMMIT')

      return {
        id: runId,
        campaignId: campaign.id,
        startedAt: now,
        status: 'running',
      }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function linkAgent(
    runId: string,
    agentRunId: string,
  ): boolean {
    return Number(db.prepare(`
      UPDATE campaign_runs
      SET agent_run_id = ?
      WHERE id = ? AND status = 'running'
      AND agent_run_id IS NULL
    `).run(
      idSchema.parse(agentRunId),
      idSchema.parse(runId),
    ).changes) === 1
  }

  function finish(
    runId: string,
    status: Exclude<CampaignRunStatus, 'running'>,
    result = '',
    now = Date.now(),
  ): boolean {
    timestampSchema.parse(now)

    return Number(db.prepare(`
      UPDATE campaign_runs
      SET status = ?,
          ended_at = MAX(started_at, ?),
          result = ?
      WHERE id = ? AND status = 'running'
    `).run(
      finalStatusSchema.parse(status),
      now,
      result.slice(0, 1000),
      idSchema.parse(runId),
    ).changes) === 1
  }

  function recoverInterrupted(
    now = Date.now(),
  ): number {
    timestampSchema.parse(now)

    return Number(db.prepare(`
      UPDATE campaign_runs
      SET status = 'interrupted',
          ended_at = MAX(started_at, ?),
          result = 'Orbit stopped before the task completed.'
      WHERE status = 'running'
    `).run(now).changes)
  }

  function history(
    campaignId: string,
    limit = 50,
  ): CampaignRun[] {
    const boundedLimit = z.number()
      .int().min(1).max(200).parse(limit)

    return db.prepare(`
      SELECT * FROM campaign_runs
      WHERE campaign_id = ?
      ORDER BY started_at DESC, rowid DESC
      LIMIT ?
    `).all(
      idSchema.parse(campaignId),
      boundedLimit,
    ).map(projectRun)
  }

  function remove(id: string): boolean {
    return Number(db.prepare(`
      DELETE FROM campaigns
      WHERE id = ?
      AND NOT EXISTS (
        SELECT 1 FROM campaign_runs
        WHERE campaign_id = campaigns.id
        AND status = 'running'
      )
    `).run(idSchema.parse(id)).changes) === 1
  }

  return {
    get,
    list,
    save,
    due,
    active,
    claim,
    linkAgent,
    finish,
    recoverInterrupted,
    history,
    remove,
    close: () => db.close(),
  }
}
