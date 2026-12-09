import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixture } from './fixtures/browser.mjs'

const useDev = process.argv.includes('--dev')
const electron = process.env.ELECTRON_EXEC_PATH ?? (existsSync('node_modules/electron/dist/electron')
  ? 'node_modules/electron/dist/electron' : '/usr/bin/electron42')
if (!useDev && !existsSync('out/main/index.js')) throw new Error('Run npm run build before the Electron browser test.')

class DebugPage {
  #socket
  #id = 0
  #pending = new Map()

  constructor(url) {
    this.#socket = new WebSocket(url)
    this.#socket.addEventListener('message', ({ data }) => {
      const reply = JSON.parse(data)
      const pending = this.#pending.get(reply.id)
      if (!pending) return
      this.#pending.delete(reply.id)
      if (reply.error) pending.reject(new Error(reply.error.message))
      else pending.resolve(reply.result)
    })
    this.#socket.addEventListener('close', () => {
      for (const { reject } of this.#pending.values()) reject(new Error('Electron debug connection closed.'))
      this.#pending.clear()
    })
  }

  ready() {
    return new Promise((resolve, reject) => {
      this.#socket.addEventListener('open', resolve, { once: true })
      this.#socket.addEventListener('error', reject, { once: true })
    })
  }

  close() { this.#socket.close() }

  send(method, params = {}) {
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`Timed out executing ${method}.`))
      }, 30_000)
      this.#pending.set(id, {
        resolve: (value) => { clearTimeout(timeout); resolve(value) },
        reject: (error) => { clearTimeout(timeout); reject(error) },
      })
      this.#socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const answer = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text)
    return answer.result.value
  }
}

async function until(read, predicate, description) {
  const max = Date.now() + 15_000
  while (Date.now() < max) {
    const result = await read()
    if (predicate(result)) return result
    await delay(50)
  }
  throw new Error(`Timed out waiting for ${description}.`)
}

const profile = await mkdtemp(join(tmpdir(), 'orbit-browser-tests-'))
const fixture = await startFixture()
const env = { ...process.env, XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile, XDG_DATA_HOME: profile }
let child
let page
let output = ''

async function launch() {
  const args = ['--remote-debugging-port=0']
  const process = useDev
    ? spawn('npm', ['run', 'dev'], { env: { ...env, REMOTE_DEBUGGING_PORT: '0' }, detached: true })
    : spawn(electron, ['.', ...args], { env, detached: true })
  child = process
  let endpoint
  let launchOutput = ''
  let startupError
  process.on('error', (error) => { startupError = error })
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('data', (data) => {
      output = (output + data).slice(-20_000)
      launchOutput = (launchOutput + data).slice(-2000)
      endpoint ??= launchOutput.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1]
    })
  }
  const debugPort = await until(async () => {
    if (startupError) throw startupError
    if (process.exitCode !== null) throw new Error(`Electron exited with code ${process.exitCode}.`)
    return endpoint
  }, Boolean, 'Electron to launch')
  const target = await until(async () => {
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json()).catch(() => [])
    return targets.find((entry) => entry.type === 'page' && entry.title === 'Orbit')
  }, Boolean, 'the Orbit workspace')
  page = new DebugPage(target.webSocketDebuggerUrl)
  await page.ready()
  await until(() => page.evaluate("document.querySelector('h1')?.textContent"), (title) => title === 'Explore the web', 'the new-tab UI')
}

async function closeWindow() {
  const closeRequest = page.evaluate('setTimeout(() => window.close(), 100); true').catch(() => undefined)
  await until(async () => child.exitCode !== null || child.signalCode !== null, Boolean, 'Orbit to close normally')
  assert.equal(child.exitCode, 0)
  await closeRequest
  page.close()
}

try {
  await launch()
  const run = (name, args = {}) => page.evaluate(`window.orbit.browser.execute(${JSON.stringify({ name, args })})`)
  const control = (command) => page.evaluate(`window.orbit.browser.control(${JSON.stringify(command)})`)
  const state = () => page.evaluate('window.orbit.browser.state()')
  const value = (result) => {
    assert.equal(result.ok, true, JSON.stringify(result.ok ? {} : result.error))
    return result.value
  }
  const act = async (name, args) => value(await run(name, args))
  const observe = (tabId) => act('browser.observe', tabId ? { tabId } : {})
  const ref = (observation, label) => {
    const item = observation.elements.find((element) => element.label === label)
    assert.ok(item, `Missing accessible label: ${label}`)
    return item.ref
  }
  const verifyError = (result, code) => {
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.equal(result.error.code, code)
  }
  assert.equal(await page.evaluate('typeof window.require'), 'undefined')
  const initial = await act('browser.list_tabs')
  assert.equal(initial.tabs.length, 1)
  const first = initial.activeId

  await act('browser.navigate', { url: fixture.url })
  await until(() => page.evaluate("document.querySelector('.address input')?.value"),
    (address) => address === fixture.url, 'the fixture to appear in the browser viewport')
  let info = await observe()
  assert.match(info.text, /Remote bridge: undefined · Node: undefined/)
  assert.doesNotMatch(JSON.stringify(info), /hidden-fixture-value/)
  assert.equal(ref(info, 'Apply locally'), ref(await observe(), 'Apply locally'))
  await act('browser.type', { ref: ref(info, 'Display name'), text: 'Orbit fixture!' })
  await act('browser.press_key', { key: 'Backspace' })
  await act('browser.select', { ref: ref(info, 'Region'), label: 'South' })
  await act('browser.click', { ref: ref(info, 'Apply locally') })
  assert.match((await observe()).text, /Applied Orbit fixture \/ South · Key Backspace on name at \d+ trusted true/)
  verifyError(await run('browser.click', { ref: ref(info, 'Disabled action') }), 'not_interactive')
  verifyError(await run('browser.type', { ref: ref(info, 'Private field'), text: 'fixture' }), 'unsupported_element')
  await act('browser.click', { ref: ref(info, 'Rename action') })
  verifyError(await run('browser.click', { ref: ref(info, 'Apply locally') }), 'stale_reference')
  info = await observe()
  await act('browser.click', { ref: ref(info, 'Replace action') })
  verifyError(await run('browser.click', { ref: ref(info, 'Different action') }), 'stale_reference')
  assert.ok((await act('browser.scroll', { y: 450 })).y > 0)
  const shot = await act('browser.screenshot')
  assert.equal(shot.mimeType, 'image/jpeg')
  assert.ok(shot.width > 0 && shot.width <= 1280 && shot.height <= 900)
  assert.equal(Buffer.from(shot.base64, 'base64').subarray(0, 2).toString('hex'), 'ffd8')
  console.log('PASS Chromium observation, input, keys, selection, clicks, stale elements, scrolling and screenshot')

  const nextLink = ref(info, 'Next page')
  const wait = act('browser.wait', { until: 'navigation', sinceUrl: fixture.url })
  await act('browser.click', { ref: nextLink })
  assert.equal((await wait).title, 'Fixture Next')
  verifyError(await run('browser.click', { ref: nextLink }), 'stale_reference')
  value(await control({ action: 'back' }))
  await act('browser.wait', { until: 'load' })
  await until(state, (snapshot) => snapshot.tabs[0].url === fixture.url && !snapshot.tabs[0].loading, 'back navigation')
  value(await control({ action: 'forward' }))
  await until(state, (snapshot) => snapshot.tabs[0].url.endsWith('/next') && !snapshot.tabs[0].loading, 'forward navigation')
  value(await control({ action: 'reload' }))
  await act('browser.wait', { until: 'load' })
  verifyError(await run('browser.navigate', { url: 'file:///etc/hosts' }), 'blocked_url')
  verifyError(await run('browser.navigate', { url: 'http://127.0.0.1:8787/' }), 'blocked_url')
  verifyError(await run('browser.navigate', { url: fixture.url + 'redirect-blocked' }), 'navigation_failed')
  verifyError(await run('browser.open_tab', { unknown: true }), 'invalid_arguments')
  await act('browser.navigate', { url: fixture.url + 'next' })
  const slow = run('browser.navigate', { url: fixture.url + 'slow' })
  await until(state, (snapshot) => snapshot.tabs[0].loading, 'slow navigation')
  value(await control({ action: 'stop' }))
  verifyError(await slow, 'cancelled')
  assert.equal((await state()).tabs[0].url, fixture.url + 'next')
  await act('browser.navigate', { url: fixture.url })
  console.log('PASS navigation, load and navigation waits, back, forward, reload, cancellation and URL validation')

  const second = await act('browser.open_tab', { url: fixture.url + 'next', activate: false })
  assert.equal((await state()).activeId, first)
  await act('browser.switch_tab', { tabId: second.id })
  assert.equal((await observe()).title, 'Fixture Next')
  verifyError(await run('browser.click', { ref: nextLink }), 'stale_reference')
  await act('browser.close_tab', { tabId: second.id })
  verifyError(await run('browser.switch_tab', { tabId: second.id }), 'tab_missing')
  const opener = await observe()
  assert.equal((await state()).activeId, first)
  await act('browser.click', { ref: ref(opener, 'Open opener popup') })
  const popupState = await until(state, (snapshot) => snapshot.tabs.some((tab) => tab.title === 'Fixture Popup' && !tab.loading), 'Chromium popup')
  assert.equal(popupState.tabs.length, 2)
  const popup = popupState.tabs.find((tab) => tab.title === 'Fixture Popup')
  assert.match((await observe(first)).text, /Popup messaged its opener/)
  await act('browser.click', { tabId: popup.id, ref: ref(await observe(popup.id), 'Close popup') })
  await until(state, (snapshot) => snapshot.tabs.length === 1 && snapshot.activeId === first, 'the website popup to close itself')
  console.log('PASS tab lifecycle and popup opener relationship')

  const login = run('browser.navigate', { url: fixture.url + 'login' })
  const challenge = (await until(state, (snapshot) => !!snapshot.login, 'the site sign-in prompt')).login
  value(await control({ action: 'login', id: challenge.id, credentials: { username: 'fixture', password: 'orbit' } }))
  assert.equal(value(await login).title, 'Fixture Signed In')
  await act('browser.navigate', { url: fixture.url })
  await act('browser.click', { ref: ref(await observe(), 'Set website session') })
  const sessionTab = await act('browser.open_tab', { url: fixture.url })
  assert.match((await observe(sessionTab.id)).text, /Website session active/)
  value(await control({ action: 'engine', engine: 'bing' }))
  value(await control({ action: 'zoom', direction: 'in' }))
  assert.equal((await state()).tabs.find((tab) => tab.id === sessionTab.id).zoom, 110)
  // Close the real window normally so Chromium writes its session to disk.
  await closeWindow()
  await launch()
  assert.equal((await state()).engine, 'bing')
  await act('browser.navigate', { url: fixture.url })
  assert.match((await observe()).text, /Website session active/)
  const splitShot = await act('browser.screenshot')
  const ui = (label) => page.evaluate(`document.querySelector('button[aria-label="${label}"]')?.click()`)
  await ui('Settings')
  await until(() => page.evaluate("document.querySelector('h1')?.textContent"), (title) => title === 'Settings', 'Settings')
  await ui('Chat only')
  assert.equal(await page.evaluate("document.querySelector('.browser-pane').hidden"), true)
  await ui('Browser only')
  assert.equal(await page.evaluate("document.querySelector('.chat-slot').hidden"), true)
  await until(() => run('browser.screenshot'), (result) => result.ok && result.value.width > splitShot.width, 'the native browser viewport to expand')
  await ui('Split view')
  assert.equal(await page.evaluate("document.querySelector('.chat-slot').hidden"), false)

  const accountBefore = await page.evaluate('window.orbit.state()')
  value(await control({ action: 'clear' }))
  const cleared = await state()
  assert.equal(cleared.tabs.length, 1)
  assert.equal(cleared.engine, 'bing')
  assert.equal(cleared.tabs[0].url, '')
  await act('browser.navigate', { url: fixture.url })
  assert.match((await observe()).text, /No website session/)
  assert.deepEqual(await page.evaluate('window.orbit.state()'), accountBefore)
  await page.evaluate("document.querySelector('.mode-selector button:last-child')?.click()")
  await until(() => page.evaluate("!!document.querySelector('textarea[aria-label=\"Task objective\"]')"),
    Boolean, 'Agent mode')
  assert.equal(await page.evaluate("document.querySelector('.agent-form button[type=submit]')?.disabled"), true)
  await ui('History')
  await until(() => page.evaluate("document.querySelector('.settings-inner h1')?.textContent"),
    (title) => title === 'Task history', 'persisted task history view')
  assert.deepEqual(await page.evaluate('window.orbit.agent.history()'), [])
  await closeWindow()
  console.log('PASS website authentication, persisted browser sessions and settings, data clearing, zoom and native workspace resizing')
} catch (error) {
  console.error(output)
  throw error
} finally {
  page?.close()
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGTERM') } catch { /* Already closed. */ }
  }
  await fixture.close()
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve))
    await Promise.race([exited, delay(2500)])
  }
  child?.stdout?.destroy()
  child?.stderr?.destroy()
  child?.unref()
  await rm(profile, { force: true, recursive: true, maxRetries: 3 })
}
