import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { startFixture } from './fixtures/browser.mjs'

const root = await mkdtemp(join(tmpdir(), 'orbit-agent-fixture-'))
let fixture
let researchFixture
try {
  if (process.argv.includes('--existing-fixture')) {
    const response = await fetch('http://127.0.0.1:4179/', { signal: AbortSignal.timeout(2000), redirect: 'error' })
    if (!response.ok || !(await response.text()).includes('<title>Orbit Browser Fixture</title>')) {
      throw new Error('The running localhost server is not the Orbit browser fixture.')
    }
  } else {
    fixture = await startFixture(4179)
  }
  researchFixture = await startFixture()
  await build({
    configFile: false,
    publicDir: false,
    ssr: { noExternal: true, external: ['electron'] },
    build: {
      ssr: 'tests/agent.browser.ts', target: 'node22', outDir: root, emptyOutDir: false,
      rolldownOptions: { external: ['electron'], output: { entryFileNames: 'fixture.mjs' } },
    },
  })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'orbit-agent-fixture-test', type: 'module', main: 'fixture.mjs' }))
  const executable = process.env.ELECTRON_EXEC_PATH ?? (existsSync('node_modules/electron/dist/electron')
    ? 'node_modules/electron/dist/electron' : '/usr/bin/electron42')
  const result = await new Promise((resolve, reject) => {
    const child = spawn(executable, [root], {
      env: { ...process.env, ORBIT_TEST_PROFILE: root, ORBIT_RESEARCH_FIXTURE: researchFixture.url, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root },
      stdio: 'inherit',
    })
    const timer = setTimeout(() => child.kill('SIGTERM'), 38_000)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', (code) => { clearTimeout(timer); resolve(code ?? 1) })
  })
  process.exitCode = result
} finally {
  await Promise.all([fixture?.close(), researchFixture?.close()])
  await rm(root, { force: true, recursive: true, maxRetries: 3 })
}
