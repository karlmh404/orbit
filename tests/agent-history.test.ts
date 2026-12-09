import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openHistory } from '../src/main/agent/history'
import type { AgentRun } from '../src/shared/agent'
import { defaultBudgets } from '../src/shared/agent'

it('restores a checkpoint as interrupted without recovering approval or private input', () => {
  const root = mkdtempSync(join(tmpdir(), 'orbit-history-test-'))
  try {
    const store = openHistory(root)
    const run: AgentRun = {
      id: 'test', status: 'awaiting_approval', startedAt: Date.now(), objective: 'private objective',
      model: 'test-model', budgets: defaultBudgets, plan: ['private form data'], criteria: ['check page'],
      events: [{ id: 1, at: Date.now(), kind: 'tool', message: 'private form data', tool: 'browser.type' }],
      evidence: [], actions: 1, modelRequests: 2, recoveries: 0, failures: 0, verified: 0,
      approval: { id: 'test-approval', risk: 'submission', detail: 'private form data', origin: 'https://example.test' },
    }
    store.save(run)
    store.close()
    const reopened = openHistory(root)
    try {
      const row = reopened.history()[0]
      expect(row.status).toBe('failed')
      expect(row.result).toMatch(/closed during/)
      expect(row.actions).toBe(1)
      expect(JSON.stringify(row)).not.toMatch(/private|test-approval|example.test/)
    } finally { reopened.close() }
  } finally { rmSync(root, { force: true, recursive: true }) }
})
