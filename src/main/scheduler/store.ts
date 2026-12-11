import { DatabaseSync } from 'node:sqlite'
import {
  canonicalLeadURL,
  collectResearchLeads,
  type ResearchEvidence,
} from '../../shared/campaign-results'
import type {
  CampaignLead,
  CampaignCollection,
} from '../../shared/scheduler'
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

    CREATE TABLE IF NOT EXISTS campaign_retries (
      campaign_id TEXT PRIMARY KEY
        REFERENCES campaigns(id) ON DELETE CASCADE,
      attempts INTEGER NOT NULL
        CHECK (attempts BETWEEN 1 AND 2),
      due_at INTEGER
    );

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

    CREATE TABLE IF NOT EXISTS campaign_recovery_blocks (
      run_id TEXT PRIMARY KEY
        REFERENCES campaign_runs(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS scheduler_single_run
      ON campaign_runs(status)
      WHERE status = 'running';

    CREATE TABLE IF NOT EXISTS campaign_leads (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL
        REFERENCES campaigns(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL
        REFERENCES campaign_runs(id) ON DELETE CASCADE,
      url TEXT UNIQUE NOT NULL,
      evidence TEXT NOT NULL,
      discovered_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'new'
    );

    CREATE INDEX IF NOT EXISTS campaign_leads_status
      ON campaign_leads(status, discovered_at);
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

      ...(row.retry_at == null ? {} : {
        retryAt: Number(row.retry_at),
      }),

      ...(row.retry_attempts == null ? {} : {
        retryAttempts: Number(row.retry_attempts),
      }),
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
      SELECT c.*,
        r.due_at AS retry_at,
        r.attempts AS retry_attempts
      FROM campaigns c
      LEFT JOIN campaign_retries r
        ON r.campaign_id = c.id
      WHERE c.id = ?
    `).get(idSchema.parse(id))

    return row ? project(row) : undefined
  }

  function list(): Campaign[] {
    return db.prepare(`
      SELECT c.*,
        r.due_at AS retry_at,
        r.attempts AS retry_attempts
      FROM campaigns c
      LEFT JOIN campaign_retries r
        ON r.campaign_id = c.id
      ORDER BY c.created_at DESC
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

    const configuration = JSON.stringify({
      ...input,
      retryInterruptedResearch:
        input.retryInterruptedResearch ??
        previous?.retryInterruptedResearch,
    })

    let next = now + intervalMilliseconds[input.interval]

    if (
      previous &&
      previous.interval === input.interval &&
      previous.enabled === input.enabled
    ) {
      next = previous.nextRunAt
    }

    db.exec('BEGIN IMMEDIATE')

    try {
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

      db.prepare(`
        DELETE FROM campaign_retries
        WHERE campaign_id = ?
      `).run(id)

      const saved = get(id)!

      db.exec('COMMIT')

      return saved
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function due(now = Date.now()): Campaign[] {
    timestampSchema.parse(now)

    return db.prepare(`
      SELECT c.*,
        r.due_at AS retry_at,
        r.attempts AS retry_attempts
      FROM campaigns c
      LEFT JOIN campaign_retries r
        ON r.campaign_id = c.id
      WHERE c.enabled = 1
        AND (
          c.next_run_at <= ?
          OR r.due_at <= ?
        )
      ORDER BY MIN(
        c.next_run_at,
        COALESCE(r.due_at, c.next_run_at)
      ) ASC
    `).all(now, now).map(project)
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
        (
          campaign.nextRunAt > now &&
          (
            campaign.retryAt === undefined ||
            campaign.retryAt > now
          )
        ) ||
        active()
      ) {
        db.exec('COMMIT')
        return undefined
      }

      const runId = randomUUID()

      const isRetry =
        campaign.nextRunAt > now &&
        campaign.retryAt !== undefined &&
        campaign.retryAt <= now

      const next = isRetry
        ? campaign.nextRunAt
        : nextCampaignTime(
            campaign.nextRunAt,
            now,
            campaign.interval,
          )

      if (isRetry) {
        // Consume the pending retry, but retain the
        // attempt counter across interrupted runs.
        db.prepare(`
          UPDATE campaign_retries
          SET due_at = NULL
          WHERE campaign_id = ?
        `).run(campaign.id)
      } else {
        // A new regular cycle has its own recovery
        // allowance. An overdue regular run wins.
        db.prepare(`
          DELETE FROM campaign_retries
          WHERE campaign_id = ?
        `).run(campaign.id)
      }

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

  function suppressRecovery(runId: string): void {
    db.prepare(`
      INSERT INTO campaign_recovery_blocks (run_id)
      SELECT id FROM campaign_runs
      WHERE id = ? AND status = 'running'
      ON CONFLICT(run_id) DO NOTHING
    `).run(idSchema.parse(runId))
  }

  function recoverInterrupted(
    now = Date.now(),
    allowRecovery = false,
  ): number {
    timestampSchema.parse(now)

    db.exec('BEGIN IMMEDIATE')

    try {
      const interrupted = active()

      const count = Number(db.prepare(`
        UPDATE campaign_runs
        SET status = 'interrupted',
            ended_at = MAX(started_at, ?),
            result = 'Orbit stopped before the task completed.'
        WHERE status = 'running'
      `).run(now).changes)

      const recoveryBlocked = interrupted
        ? !!db.prepare(`
            SELECT run_id FROM campaign_recovery_blocks
            WHERE run_id = ?
          `).get(interrupted.id)
        : false

      if (
        allowRecovery &&
        interrupted &&
        count === 1 &&
        !recoveryBlocked
      ) {
        const campaign = get(interrupted.campaignId)

        if (
          campaign?.enabled &&
          campaign.retryInterruptedResearch &&
          campaign.updatedAt <= interrupted.startedAt
        ) {
          const attempts = campaign.retryAttempts ?? 0

          const delays = [
            5 * 60 * 1000,
            15 * 60 * 1000,
          ]

          const delay = delays[attempts]

          if (delay !== undefined) {
            const retryAt = now + delay

            if (
              Number.isSafeInteger(retryAt) &&
              retryAt < campaign.nextRunAt
            ) {
              db.prepare(`
                INSERT INTO campaign_retries (
                  campaign_id, attempts, due_at
                )
                VALUES (?, ?, ?)
                ON CONFLICT(campaign_id)
                DO UPDATE SET
                  attempts = excluded.attempts,
                  due_at = excluded.due_at
              `).run(
                campaign.id,
                attempts + 1,
                retryAt,
              )

              db.prepare(`
                UPDATE campaign_runs
                SET result = ?
                WHERE id = ?
              `).run(
                'Interrupted research. Recovery attempt ' +
                (attempts + 1) +
                ' scheduled.',
                interrupted.id,
              )
            }
          }
        }
      }

      db.exec('COMMIT')

      return count
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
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

  function runNow(
    id: string,
    now = Date.now(),
  ): boolean {
    idSchema.parse(id)
    timestampSchema.parse(now)

    db.exec('BEGIN IMMEDIATE')

    try {
      const changed = Number(db.prepare(`
        UPDATE campaigns
        SET next_run_at = ?
        WHERE id = ?
          AND enabled = 1
          AND NOT EXISTS (
            SELECT 1 FROM campaign_runs
            WHERE status = 'running'
          )
      `).run(now, id).changes) === 1

      if (changed) {
        db.prepare(`
          DELETE FROM campaign_retries
          WHERE campaign_id = ?
        `).run(id)
      }

      db.exec('COMMIT')

      return changed
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function collect(
    campaignId: string,
    runId: string,
    evidence: readonly ResearchEvidence[],
    trackedURLs: readonly string[] = [],
    now = Date.now(),
  ): CampaignCollection {
    idSchema.parse(campaignId)
    idSchema.parse(runId)
    timestampSchema.parse(now)

    const result: CampaignCollection = {
      discovered: 0,
      duplicates: 0,
      rejected: 0,
    }

    const validRun = db.prepare(`
      SELECT id FROM campaign_runs
      WHERE id = ? AND campaign_id = ?
    `).get(runId, campaignId)

    if (!validRun) {
      throw new Error('Campaign execution not found.')
    }

    const existing = new Set(
      trackedURLs
        .map(canonicalLeadURL)
        .filter((url): url is string => !!url)
    )

    const candidates =
      collectResearchLeads(evidence)

    result.rejected = evidence.filter(
      item => !canonicalLeadURL(item.source)
    ).length

    db.exec('BEGIN IMMEDIATE')

    try {
      const insert = db.prepare(`
        INSERT INTO campaign_leads (
          id, campaign_id, run_id, url,
          evidence, discovered_at, status
        )
        VALUES (?, ?, ?, ?, ?, ?, 'new')
        ON CONFLICT(url) DO NOTHING
      `)

      for (const lead of candidates) {
        if (existing.has(lead.url)) {
          result.duplicates++
          continue
        }

        const saved = insert.run(
          randomUUID(),
          campaignId,
          runId,
          lead.url,
          JSON.stringify(lead.evidence),
          now,
        )

        if (Number(saved.changes) === 1) {
          result.discovered++
        } else {
          result.duplicates++
        }
      }

      db.exec('COMMIT')

      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function knownLeadURLs(
    campaignId: string,
  ): string[] {
    return db.prepare(`
      SELECT url FROM campaign_leads
      WHERE campaign_id = ?
      ORDER BY discovered_at DESC, id ASC
      LIMIT 30
    `).all(
      idSchema.parse(campaignId)
    ).map(row => String(row.url))
  }

  function leads(limit = 100): CampaignLead[] {
    const bounded = z.number()
      .int().min(1).max(500).parse(limit)

    return db.prepare(`
      SELECT * FROM campaign_leads
      ORDER BY
        CASE status
          WHEN 'new' THEN 0
          WHEN 'reviewed' THEN 1
          ELSE 2
        END,
        discovered_at DESC
      LIMIT ?
    `).all(bounded).map(row => ({
      id: String(row.id),
      campaignId: String(row.campaign_id),
      runId: String(row.run_id),
      url: String(row.url),
      evidence: z.array(
        z.string().max(500)
      ).max(8).parse(
        JSON.parse(String(row.evidence))
      ),
      discoveredAt: Number(row.discovered_at),
      status: z.enum([
        'new', 'reviewed', 'dismissed',
      ]).parse(row.status),
    }))
  }

  function reviewLead(
    id: string,
    status: 'reviewed' | 'dismissed',
  ): boolean {
    return Number(db.prepare(`
      UPDATE campaign_leads
      SET status = ?
      WHERE id = ? AND status = 'new'
    `).run(
      z.enum(['reviewed', 'dismissed']).parse(status),
      idSchema.parse(id),
    ).changes) === 1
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
    suppressRecovery,
    history,
    runNow,
    collect,
    knownLeadURLs,
    leads,
    reviewLead,
    remove,
    close: () => db.close(),
  }
}
