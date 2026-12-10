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
            if (!page?.text.includes(phrase)) {
              console.error(
                '=== ACTUAL FIXTURE OBSERVATION ===',
                JSON.stringify(page, null, 2),
              )
            }

            assert.ok(page && page.text.includes(phrase), 'Actual Chromium observation must contain the success message.')
            return decision('complete', { evidence: [{ observation: page.id, criterion: 1, excerpt: phrase }] })
          default: return decision('fail', { reason: 'insufficient_evidence' })
        }
      },
    },
  })
  const timeout = setTimeout(() => app.exit(1), 90_000)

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
    const raw_navigate = research.registry.get('browser.navigate')!

    const navigate = {
      ...raw_navigate,

      async execute(
        ...args: Parameters<typeof raw_navigate.execute>
      ) {
        const result = await raw_navigate.execute(...args)

        if (!result.ok) {
          console.error(
            '[FIXTURE TOOL FAILURE: browser.navigate]',
            JSON.stringify({
              args: args[0],
              result,
            }, null, 2),
          )
        }

        return result
      },
    }
    const raw_observe = research.registry.get('browser.observe')!

    const observe = {
      ...raw_observe,

      async execute(
        ...args: Parameters<typeof raw_observe.execute>
      ) {
        const result = await raw_observe.execute(...args)

        if (!result.ok) {
          console.error(
            '[FIXTURE TOOL FAILURE: browser.observe]',
            JSON.stringify({
              args: args[0],
              result,
            }, null, 2),
          )
        }

        return result
      },
    }
    const raw_click = research.registry.get('browser.click')!

    const click = {
      ...raw_click,

      async execute(
        ...args: Parameters<typeof raw_click.execute>
      ) {
        const result = await raw_click.execute(...args)

        if (!result.ok) {
          console.error(
            '[FIXTURE TOOL FAILURE: browser.click]',
            JSON.stringify({
              args: args[0],
              result,
            }, null, 2),
          )
        }

        return result
      },
    }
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
    const perceptionSignal = AbortSignal.timeout(10_000)
    const perceptionURL = new URL('perception', researchURL).href

    assert.equal(
      (await navigate.execute(
        { url: perceptionURL }, perceptionSignal
      )).ok, true
    )

    const french = await observe.execute(
      {}, perceptionSignal, 'observe'
    )

    assert.ok(
      french.ok &&
      french.observation?.obstacle?.rejectRef
    )

    const accept = french.observation.elements.find(
      item => item.label === 'Tout accepter'
    )

    assert.ok(accept)

    assert.equal(
      (await click.execute(
        { ref: accept.ref },
        perceptionSignal,
        'cookie_reject'
      )).ok,
      false
    )

    assert.equal(
      (await click.execute(
        { ref: french.observation.obstacle.rejectRef },
        perceptionSignal,
        'cookie_reject'
      )).ok,
      true
    )

    const crowded = await observe.execute(
      {}, perceptionSignal, 'observe'
    )

    assert.ok(crowded.ok && crowded.observation)
    assert.ok(crowded.observation.elements.length <= 40)
    assert.equal(crowded.observation.truncated, true)

    assert.ok(crowded.observation.text.includes(
      'The verified opportunity requires Python and machine learning skills.'
    ))

    const focused = await observe.execute(
      { focus: 'Voir les opportunités disponibles' },
      perceptionSignal,
      'observe'
    )

    assert.ok(focused.ok && focused.observation)

    const target = focused.observation.elements.find(
      item => item.label === 'Voir les opportunités disponibles'
    )

    assert.ok(target, 'Targeted discovery must find the late control.')

    assert.equal(
      focused.observation.elements.some(
        item => item.label === 'Hidden control'
      ),
      false
    )

    assert.ok(!JSON.stringify(focused.observation)
      .includes('orbit-private-test-value'))

    assert.equal(
      (await click.execute(
        { ref: target.ref },
        perceptionSignal,
        'link'
      )).ok,
      true
    )

    assert.equal(
      research.url(),
      new URL('next', researchURL).href,
      'Link navigation must finish before the next browser operation.'
    )

    console.log('PASS synchronized link navigation')
    console.log('PASS adaptive perception, focused discovery, private field omission and French cookie rejection')

    const semanticSignal = AbortSignal.timeout(10_000)

    console.log('=== SEMANTIC NAVIGATION ===')

    const semanticNavigation = await navigate.execute({
      url: new URL('semantic', researchURL).href
    }, semanticSignal)

    assert.equal(
      semanticNavigation.ok,
      true,
      JSON.stringify(semanticNavigation)
    )

    const semantic = await observe.execute(
      { focus: 'Review opportunity' },
      semanticSignal,
      'observe'
    )

    assert.ok(semantic.ok && semantic.observation)

    const snapshot = semantic.observation

    assert.ok(snapshot.schemaTypes?.includes('JobPosting'))
    assert.ok(snapshot.schemaTypes?.includes('Organization'))

    assert.ok(
      !snapshot.schemaTypes?.includes('UnknownCustomType')
    )

    assert.ok(
      snapshot.accessibility?.headings.includes(
        'Semantic fixture heading'
      )
    )

    assert.ok(
      snapshot.accessibility?.matches.some(
        item => item.label === 'Review opportunity'
      )
    )

    const serialized = JSON.stringify(snapshot)

    assert.ok(!serialized.includes('orbit-ax-private-sentinel'))
    assert.ok(!serialized.includes('orbit-metadata-private-sentinel'))

    const ordinary = await observe.execute(
      {}, semanticSignal, 'observe'
    )

    assert.ok(ordinary.ok && ordinary.observation)
    assert.equal(ordinary.observation.accessibility, undefined)

    console.log('PASS native accessibility and semantic metadata')

    const nativeSignal = AbortSignal.timeout(15_000)

    assert.equal(
      (await navigate.execute({
        url: new URL('native-input', researchURL).href,
      }, nativeSignal)).ok,
      true
    )

    async function nativeRef(label: string) {
      const current = await observe.execute(
        {}, nativeSignal, 'observe',
      )

      assert.ok(current.ok && current.observation)

      const element = current.observation.elements.find(
        item => item.label === label,
      )

      assert.ok(element, 'Missing native fixture: ' + label)
      return element.ref
    }

    // An overlay must prevent the click.
    const covered = await click.execute(
      { ref: await nativeRef('Native target') },
      nativeSignal,
      'approved',
    )

    assert.equal(covered.ok, false)

    // Remove the overlay with an independently authorized action.
    assert.equal(
      (await click.execute(
        { ref: await nativeRef('Remove cover') },
        nativeSignal,
        'approved',
      )).ok,
      true,
    )

    assert.equal(
      (await click.execute(
        { ref: await nativeRef('Native target') },
        nativeSignal,
        'approved',
      )).ok,
      true,
    )

    const trusted = await observe.execute(
      {}, nativeSignal, 'observe',
    )

    assert.ok(
      trusted.ok &&
      trusted.observation?.text.includes(
        'Trusted click verified',
      ),
    )

    // Moving the mouse changes this button's label.
    // The second reference check must reject the click.
    const hover = await click.execute(
      { ref: await nativeRef('Hover sensitive') },
      nativeSignal,
      'approved',
    )

    assert.equal(hover.ok, false)

    const finalNative = await observe.execute(
      {}, nativeSignal, 'observe',
    )

    assert.ok(
      finalNative.ok &&
      finalNative.observation?.text.includes(
        'Trusted click verified',
      ),
    )

    console.log('PASS native trusted clicks, overlay rejection and hover revalidation')

    const textSignal = AbortSignal.timeout(15_000)

    assert.equal(
      (await navigate.execute({
        url: new URL('native-text', researchURL).href,
      }, textSignal)).ok,
      true,
    )

    const type = research.registry.get('browser.type')!

    async function textRef(label: string) {
      const current = await observe.execute(
        {}, textSignal, 'observe',
      )

      assert.ok(current.ok && current.observation)

      const control = current.observation.elements.find(
        item => item.label === label,
      )

      assert.ok(control, 'Missing text control: ' + label)

      return control.ref
    }

    // Replace existing text, including Unicode characters.
    const desired = 'Étudiant — recherche IA'

    const typed = await type.execute({
      ref: await textRef('Search phrase'),
      text: desired,
    }, textSignal, 'prepare')

    assert.ok(typed.ok)
    assert.equal(typed.formState?.changed, true)

    const nativeTextPage = await observe.execute(
      {}, textSignal, 'observe',
    )

    assert.ok(nativeTextPage.ok && nativeTextPage.observation)

    assert.ok(nativeTextPage.observation.text.includes(
      'Trusted text events: 1 / Value: ' + desired,
    ))

    assert.equal(
      nativeTextPage.observation.elements.find(
        element => element.label === 'Search phrase',
      )?.preparationMatches,
      true,
    )

    // Identical requests must not send text twice.
    const repeatedText = await type.execute({
      ref: await textRef('Search phrase'),
      text: desired,
    }, textSignal, 'prepare')

    assert.ok(repeatedText.ok)
    assert.equal(repeatedText.formState?.changed, false)

    // Refuse to type into an unintended field.
    const redirectedText = await type.execute({
      ref: await textRef('Redirect focus'),
      text: 'Do not insert',
    }, textSignal, 'prepare')

    assert.equal(redirectedText.ok, false)

    // Respect read-only and maximum-length constraints.
    const readOnlyText = await type.execute({
      ref: await textRef('Read only field'),
      text: 'Changed',
    }, textSignal, 'prepare')

    assert.equal(readOnlyText.ok, false)

    const oversizedText = await type.execute({
      ref: await textRef('Short field'),
      text: 'Too long',
    }, textSignal, 'prepare')

    assert.equal(oversizedText.ok, false)

    const finalTextPage = await observe.execute(
      {}, textSignal, 'observe',
    )

    assert.ok(finalTextPage.ok && finalTextPage.observation)

    assert.ok(finalTextPage.observation.text.includes(
      'Trusted text events: 1 / Value: ' + desired,
    ))

    assert.ok(finalTextPage.observation.text.includes(
      'Other field untouched',
    ))

    console.log('PASS native Unicode text replacement, idempotency, focus protection and field constraints')

    const scrollSignal = AbortSignal.timeout(15_000)

    assert.equal(
      (await navigate.execute({
        url: new URL('nested-scroll', researchURL).href,
      }, scrollSignal)).ok,
      true,
    )

    const scroll = research.registry.get('browser.scroll')!

    async function scrollObservation() {
      const result = await observe.execute(
        {}, scrollSignal, 'observe',
      )

      assert.ok(result.ok && result.observation)
      return result.observation
    }

    const initialScroll = await scrollObservation()

    const scrollAnchor = initialScroll.elements.find(
      element => element.label === 'Result anchor',
    )

    const outsideControl = initialScroll.elements.find(
      element => element.label === 'Outside control',
    )

    assert.ok(scrollAnchor && outsideControl)

    const initialRegion = initialScroll.scrollRegions?.find(
      item => item.anchorRef === scrollAnchor.ref,
    )

    assert.ok(initialRegion)
    assert.equal(initialRegion.y, 0)
    assert.ok(initialRegion.maxY > 500)

    // Scroll the nested panel without moving the page.
    assert.equal(
      (await scroll.execute({
        ref: scrollAnchor.ref,
        y: 450,
      }, scrollSignal)).ok,
      true,
    )

    // Wait for the fixture's asynchronous scroll event.
    const wait = research.registry.get('browser.wait')!

    assert.equal(
      (await wait.execute({
        until: 'duration',
        ms: 150,
      }, scrollSignal)).ok,
      true,
    )

    const nestedScroll = await scrollObservation()

    assert.equal(nestedScroll.position?.y, 0)

    assert.ok(
      nestedScroll.scrollRegions?.some(
        item => item.y >= 120
      ),
    )

    assert.ok(
      nestedScroll.elements.some(
        item => item.label === 'Newly loaded opportunity'
      ),
    )

    // A reference outside a panel must not cause
    // unexpected scrolling of the outer document.
    assert.equal(
      (await scroll.execute({
        ref: outsideControl.ref,
        y: 450,
      }, scrollSignal)).ok,
      false,
    )

    const beforeBoundary = await scrollObservation()
    const activeRegion = beforeBoundary.scrollRegions?.[0]

    assert.ok(activeRegion)

    // Reach the panel's bottom.
    assert.equal(
      (await scroll.execute({
        ref: activeRegion.anchorRef,
        y: 4000,
      }, scrollSignal)).ok,
      true,
    )

    const bottom = await scrollObservation()
    const bottomRegion = bottom.scrollRegions?.[0]

    assert.ok(bottomRegion)
    assert.equal(bottomRegion.y, bottomRegion.maxY)

    // Repeating a scroll at the boundary reports no
    // movement rather than pretending to advance.
    const boundary = await scroll.execute({
      ref: bottomRegion.anchorRef,
      y: 450,
    }, scrollSignal)

    assert.ok(boundary.ok)
    assert.ok(boundary.summary.includes('No scroll movement'))

    // Document scrolling still works without a ref.
    assert.equal(
      (await scroll.execute({
        y: 250,
      }, scrollSignal)).ok,
      true,
    )

    const outer = await scrollObservation()

    assert.ok((outer.position?.y ?? 0) > 0)

    // Navigate and verify that the old anchor is stale.
    assert.equal(
      (await navigate.execute({
        url: researchURL,
      }, scrollSignal)).ok,
      true,
    )

    assert.equal(
      (await scroll.execute({
        ref: scrollAnchor.ref,
        y: 100,
      }, scrollSignal)).ok,
      false,
    )

    console.log('PASS nested scrolling, dynamic discovery, boundary detection and stale reference protection')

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
