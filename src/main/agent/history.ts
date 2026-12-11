import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentHistory, AgentRun } from '../../shared/agent'
import { terminalRun } from '../../shared/agent'

export interface RunStore {
  save(run: AgentRun): void
  history(): AgentHistory[]
  close(): void
}

// Explicit projection keeps objectives, plan text, model output, URLs, input
// values, and raw evidence out of durable storage, even before redaction.
export function historyRecord(run: AgentRun): AgentHistory {
  return {
    id: run.id, status: run.status, startedAt: run.startedAt, endedAt: run.endedAt,
    durationMs: run.durationMs, actions: run.actions, modelRequests: run.modelRequests,
    providerAttempts: run.providerAttempts, contextSize: run.contextSize,
    failures: run.failures, recoveries: run.recoveries, verified: run.verified,
    result: run.status === 'completed' ? 'Task completed with verified browser evidence.' :
      run.status === 'partial' ? 'Task ended with verified partial findings.' :
      run.status === 'cancelled' ? 'The task was stopped.' :
      run.status === 'failed' ? 'Task ended before completion could be verified.' : undefined,
    events: run.events.map(({ id, at, kind, tool, code }) => ({
      id, at, kind, tool, code,
      message: tool ? `${tool} · ${kind}` : kind === 'verification' ? 'Verified browser evidence' : kind,
    })),
  }
}

export function openHistory(root: string): RunStore {
  const directory = join(root, 'agent')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'runs.sqlite'))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, record TEXT NOT NULL);
  `)
  const write = db.prepare('INSERT OR REPLACE INTO runs VALUES (?, ?, ?)')
  const load = db.prepare('SELECT record FROM runs ORDER BY started_at DESC LIMIT 100')
  const history = () => load.all().map(({ record }) => JSON.parse(String(record)) as AgentHistory)
  for (const run of history()) {
    if (terminalRun(run.status)) continue
    const endedAt = Date.now()
    const interrupted: AgentHistory = { ...run, status: 'failed', endedAt, durationMs: endedAt - run.startedAt,
      result: 'Orbit closed during this run. Review the browser before starting another run.' }
    write.run(run.id, run.startedAt, JSON.stringify(interrupted))
  }
  return {
    save(run) {
      write.run(run.id, run.startedAt, JSON.stringify(historyRecord(run)))
      if (terminalRun(run.status)) db.exec('DELETE FROM runs WHERE id IN (SELECT id FROM runs ORDER BY started_at DESC LIMIT -1 OFFSET 100)')
    },
    history,
    close: () => db.close(),
  }
}

export function appHistory(root: string): RunStore {
  try { return openHistory(root) }
  catch {
    // Keep chat and manual browsing available if the history database fails.
    return {
      save() { throw new Error('Task history is unavailable.') },
      history() { throw new Error('Task history is unavailable.') },
      close() {},
    }
  }
}
