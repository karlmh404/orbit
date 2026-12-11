#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'

const selected = [
  'tests/providers.test.ts',
  'tests/auto-provider.test.ts',
  'tests/application-draft.test.ts',
  'tests/agent.test.ts',
  'tests/browser.test.ts',
  'tests/scheduler.test.ts',
]

const started = performance.now()
const result = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', ...selected,
  '--reporter=json',
], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })

const durationMs = Math.round(performance.now() - started)
let report
try {
  report = JSON.parse(readFileSync('.vitest/json/output.json', 'utf8'))
} catch {
  console.error(result.stderr || result.stdout || 'Vitest benchmark report was not created.')
  process.exit(result.status ?? 1)
}

const suites = report.testResults ?? []
const assertions = suites.flatMap((suite) => suite.assertionResults ?? [])
const passed = assertions.filter((test) => test.status === 'passed').length
const failed = assertions.filter((test) => test.status === 'failed').length

console.log('Orbit benchmark: deterministic mocked fixtures')
console.log(JSON.stringify({
  fixtureSuccess: assertions.length ? passed / assertions.length : 0,
  assertions: assertions.length,
  passed,
  failed,
  durationMs,
  liveAI: false,
  livePublicSites: false,
  suites: suites.length,
}, null, 2))

rmSync('.vitest', { recursive: true, force: true })
process.exit(failed === 0 && result.status === 0 ? 0 : 1)
