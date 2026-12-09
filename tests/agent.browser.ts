import { strict as assert } from 'node:assert'
import { app, BrowserWindow } from 'electron'
import { createAgent } from '../src/main/agent/engine'
import { openHistory } from '../src/main/agent/history'
import { createScope } from '../src/main/agent/permissions'
import { startSchema } from '../src/main/agent/protocol'
import { createAgentEnvironment } from '../src/main/agent/registry'
import { createWorkspace } from '../src/main/browser/workspace'
import { terminalRun } from '../src/shared/agent'

const origin = 'http://127.0.0.1:4179'
const phrase = 'Applied Orbit Autonomous Agent / South'
const profile = process.env.ORBIT_TEST_PROFILE
if (!profile) throw new Error('The agent harness requires an isolated test profile.')
app.setName('Orbit Agent Test')
app.setPath('userData', profile)

async function run(profile: string) {
  await app.whenReady()
  const window = new BrowserWindow({
    title: 'Orbit Agent Fixture Test', width: 1000, height: 800, backgroundColor: '#17171b',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const browser = await createWorkspace(window, {
    userData: profile, downloads: profile, trustedURL: 'about:blank',
    publish() {}, shortcut() {},
  })
  browser.bounds({ x: 0, y: 0, width: 950, height: 720 })
  const store = openHistory(profile)
  let finish: (() => void) | undefined
  const ended = new Promise<void>((resolve) => { finish = resolve })
  let calls = 0

  const agent = createAgent({
    store,
    available: (model) => model === 'fixture-test-provider',
    environment: (scope) => createAgentEnvironment(browser, scope),
    publish: (run) => { if (terminalRun(run.status)) finish?.() },
    provider: {
      async stream(_model, messages, signal) {
        signal.throwIfAborted()
        const data = JSON.parse(messages[2].content.split('\n').slice(1).join('\n')) as {
          observations: { id: number; text: string; elements?: { ref: string; label: string; preparationMatches?: boolean }[] }[]
          verifiedFormActions: { control: string; state: string }[]
        }
        const page = data.observations.at(-1)
        const ref = (label: string) => {
          const element = page?.elements?.find((item) => item.label === label)
          assert.ok(element, `Expected fixture control ${label}`)
          return element.ref
        }
        const decision = (kind: string, value: object) => ({ text: JSON.stringify({ kind, ...value }) })
        switch (++calls) {
          case 1: return decision('plan', {
            steps: ['Navigate to the fixture', 'Prepare the fields', 'Apply and verify'],
            criteria: ['The expected success message appears after applying the fields'],
          })
          case 2: return decision('action', { tool: 'browser.navigate', args: { url: `${origin}/` } })
          case 3: return decision('action', { tool: 'browser.type', args: { ref: ref('Display name'), text: 'Orbit Autonomous Agent' } })
          case 4: return decision('action', { tool: 'browser.select', args: { ref: ref('Region'), label: 'South' } })
          case 5: return decision('action', { tool: 'browser.type', args: { ref: ref('Display name'), text: 'Orbit Autonomous Agent' } })
          case 6: return decision('action', { tool: 'browser.type', args: { ref: ref('Display name'), text: 'Orbit Autonomous Agent' } })
          case 7:
            assert.deepEqual(data.verifiedFormActions.map(({ control, state }) => [control, state]),
              [['Region', 'applied'], ['Display name', 'already_matched']])
            assert.equal(page?.elements?.find(({ label }) => label === 'Display name')?.preparationMatches, true)
            return decision('action', { tool: 'browser.click', args: { ref: ref('Apply locally') } })
          case 8:
            assert.ok(page && page.text.includes(phrase), 'Actual Chromium observation must contain the success message.')
            return decision('complete', { evidence: [{ observation: page.id, criterion: 1, excerpt: phrase }] })
          default: return decision('fail', { reason: 'insufficient_evidence' })
        }
      },
    },
  })
  const timeout = setTimeout(() => app.exit(1), 30_000)

  try {
    assert.equal(agent.start(startSchema.parse({
      model: 'fixture-test-provider',
      objective: `Navigate to ${origin}/. Enter Orbit Autonomous Agent in Display name, select South, click Apply locally and verify: "${phrase}".`,
    })).ok, true)
    await ended
    const run = agent.snapshot()
    assert.equal(run?.status, 'completed', JSON.stringify(run))
    assert.equal(run?.evidence[0]?.excerpt, phrase)
    assert.equal(run?.modelRequests, 8)
    assert.equal(run?.actions, 13)
    assert.equal(browser.state().agentLocked, false)
    assert.equal(browser.state().tabs.some((tab) => tab.id === browser.state().activeId && tab.url === `${origin}/`), true)
    const durable = store.history()[0]
    assert.equal(durable?.status, 'completed')
    assert.equal(durable?.verified, 1)
    assert.ok(!JSON.stringify(durable).includes('Orbit Autonomous Agent'))
    agent.dispose()
    const restored = openHistory(profile)
    assert.equal(restored.history()[0]?.id, run?.id)
    restored.close()

    const scope = createScope(startSchema.parse({
      objective: 'Read the public example site.', model: 'fixture-test-provider', allowedHosts: ['example.test'],
    }))
    const scoped = createAgentEnvironment(browser, scope)
    const signal = AbortSignal.timeout(10_000)
    await scoped.initialize(signal)
    // An operator may have navigated while the task was paused.
    const manual = await browser.execute({ name: 'browser.navigate', args: { url: `${origin}/` } })
    assert.equal(manual.ok, true)
    scoped.lock(true)
    const denied = await scoped.registry.get('browser.observe')?.execute({}, signal, 'observe')
    assert.deepEqual(denied && !denied.ok && denied.code, 'out_of_scope')
    scoped.lock(false)

    const researchURL = new URL('research', process.env.ORBIT_RESEARCH_FIXTURE).href
    const research = createAgentEnvironment(browser, createScope(startSchema.parse({
      objective: `Read the bulletin at ${researchURL}.`, model: 'fixture-test-provider',
    })))
    const researchSignal = AbortSignal.timeout(10_000)
    research.lock(true)
    await research.initialize(researchSignal)
    const navigate = research.registry.get('browser.navigate')!
    const observe = research.registry.get('browser.observe')!
    const click = research.registry.get('browser.click')!
    assert.equal((await navigate.execute({ url: researchURL }, researchSignal)).ok, true)
    const obstructed = await observe.execute({}, researchSignal, 'observe')
    assert.ok(obstructed.ok && obstructed.observation?.obstacle?.rejectRef)
    const acceptance = obstructed.observation.elements.find(({ label }) => label === 'Accept all')
    assert.ok(acceptance)
    assert.equal((await click.execute({ ref: acceptance.ref }, researchSignal, 'cookie_reject')).ok, false)
    assert.equal((await click.execute({ ref: obstructed.observation.obstacle.rejectRef }, researchSignal, 'cookie_reject')).ok, true)
    const bulletin = await observe.execute({}, researchSignal, 'observe')
    assert.ok(bulletin.ok && bulletin.observation?.text.includes('The public bulletin was published on 4 April.'))
    assert.equal(bulletin.observation?.obstacle, undefined)
    research.lock(false)
    console.log('PASS real Chromium cookie rejection; the same policy refuses acceptance')
    console.log('PASS autonomous engine + real Chromium fixture + verified page evidence + persistent history')
    clearTimeout(timeout)
    browser.dispose()
    window.destroy()
    app.exit(0)
  } catch (error) {
    console.error(error)
    clearTimeout(timeout)
    agent.dispose()
    browser.dispose()
    window.destroy()
    app.exit(1)
  }
}

void run(profile).catch((error) => {
  console.error(error)
  app.exit(1)
})
