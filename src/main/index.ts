import { createProceduralStore } from './agent/skills/procedural'
import { registerApplicationsIpc } from './applications/ipc'
import { createScheduler } from './scheduler/runner'
import { openApplications } from './applications/store'
import { registerSchedulerIpc } from './scheduler/ipc'
import { retrieveTaskMemory } from './memory/retrieval'
import { registerMemoryIpc } from './memory/ipc'
import { app, BrowserWindow, ipcMain, Menu, safeStorage, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHATGPT_USAGE_URL, createChatGPT } from '@siwc/local'
import { createAccount } from './account'
import { credentialEncryption } from './credentials'
import { chatGPTProvider } from './model-provider'
import { createGroqAccount } from './providers/groq-account'
import { createCompatibleProvider } from './providers/compatible'
import { createIntelligenceRouter, isGroqModel } from './providers/groq'
import { chatRequest, requestId } from './requests'
import { registerBrowserIpc } from './browser/ipc'
import { bindShortcuts } from './browser/tabs'
import { createAgent } from './agent/engine'
import { appHistory } from './agent/history'
import { registerAgentIpc } from './agent/ipc'
import { createAgentEnvironment } from './agent/registry'
import { createWorkspace } from './browser/workspace'
import type { BrowserShortcut } from '../shared/browser'
import { createAutoProvider, AUTO_MODEL } from './providers/auto'

app.setName('Orbit')
// Chromium does not auto-select Secret Service on Hyprland.
if (process.platform === 'linux' && process.env.XDG_CURRENT_DESKTOP?.toLowerCase().split(':').includes('hyprland') &&
    !app.commandLine.hasSwitch('password-store')) {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
}
// Disable Vulkan on Wayland to avoid initialization incompatibility, but retain other GPU acceleration paths.
if (process.platform === 'linux' &&
    process.env.XDG_SESSION_TYPE?.toLowerCase() === 'wayland') {
  // Chromium's Wayland Vulkan integration is unreliable on some Hyprland/NVIDIA
  // combinations. Disable Vulkan only; retain other GPU acceleration paths.
  if (!app.commandLine.hasSwitch('disable-vulkan')) {
    app.commandLine.appendSwitch('disable-vulkan')
  }
}

async function start() {
  const localPage = join(import.meta.dirname, '../renderer/index.html')
  const devURL = process.env.NODE_ENV_ELECTRON_VITE === 'development' ? process.env.ELECTRON_RENDERER_URL : undefined
  const trustedURL = devURL ? new URL(devURL).href : pathToFileURL(localPage).href
  const encryption = credentialEncryption(safeStorage)
  const client = createChatGPT({
    appName: 'Orbit',
    appId: 'orbit-agent',
    redirectPort: 8787,
    storageDir: join(app.getPath('userData'), 'chatgpt'),
    credentialEncryption: encryption,
    async openBrowser(url) {
      const target = new URL(url)
      if (target.origin !== 'https://auth.openai.com' || target.username || target.password) {
        throw new Error('Unexpected authorization origin.')
      }
      await shell.openExternal(target.href)
    },
  })

  Menu.setApplicationMenu(null)
  const window = new BrowserWindow({
    title: 'Orbit',
    width: 1280, height: 800,
    minWidth: 680, minHeight: 540,
    autoHideMenuBar: true,
    backgroundColor: '#111114',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  })
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  contents.session.setPermissionCheckHandler(() => false)

  function send(channel: string, value: unknown) {
    if (!contents.isDestroyed() && contents.getURL() === trustedURL) contents.send(channel, value)
  }
  const provider = chatGPTProvider(client)
  const groq = createGroqAccount(
    app.getPath('userData'), encryption,
  )
  const groqReady = groq.initialize()

  const gemini = createGroqAccount(
    app.getPath('userData'), encryption, {
      id: 'gemini',
      label: 'Gemini',
      createProvider: (key, fetcher) =>
        createCompatibleProvider('gemini', key, fetcher),
    },
  )

  const openrouter = createGroqAccount(
    app.getPath('userData'), encryption, {
      id: 'openrouter',
      label: 'OpenRouter',
      createProvider: (key, fetcher) =>
        createCompatibleProvider('openrouter', key, fetcher),
    },
  )

  const externalAccounts = { gemini, openrouter }

  const externalReady = Promise.all([
    gemini.initialize(),
    openrouter.initialize(),
  ])
  const auto = createAutoProvider(() => [
    ...groq.snapshot().models.map((item, index) => ({
      slug: item.slug,
      priority: index,
      provider: groq.provider,
    })),
    ...openrouter.snapshot().models.map((item, index) => ({
      slug: item.slug,
      priority: 100 + index,
      provider: openrouter.provider,
    })),
  ])
  const agentProvider = createIntelligenceRouter(
    provider, {
      groq: groq.provider,
      gemini: gemini.provider,
      openrouter: openrouter.provider,
      'auto': auto,
    },
  )
  const account = createAccount(client, provider, encryption.isAvailable,
    (state) => send('orbit:account', state))

  function handle(channel: string, run: (value: unknown) => unknown) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, value: unknown) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame?.url !== trustedURL) throw new Error('Untrusted Orbit request.')
      return run(value)
    })
  }
  for (const [id, service] of Object.entries(externalAccounts)) {
    handle(`${id}:state`, async () => {
      await externalReady
      return service.snapshot()
    })
    handle(`${id}:connect`, async value => {
      await externalReady
      if (agent.busy()) return service.snapshot()
      return service.connect(value)
    })
    handle(`${id}:refresh`, async () => {
      await externalReady
      if (agent.busy()) return service.snapshot()
      return service.refresh()
    })
    handle(`${id}:disconnect`, async () => {
      await externalReady
      if (agent.busy()) return service.snapshot()
      return service.disconnect()
    })
  }

  handle('groq:state', async () => {
    await groqReady
    return groq.snapshot()
  })
  handle('groq:connect', async value => {
    await groqReady
    if (agent.busy()) return groq.snapshot()
    return groq.connect(value)
  })
  handle('groq:refresh', async () => {
    await groqReady
    if (agent.busy()) return groq.snapshot()
    return groq.refresh()
  })
  handle('groq:disconnect', async () => {
    await groqReady
    if (agent.busy()) return groq.snapshot()
    return groq.disconnect()
  })
  handle('orbit:state', account.snapshot)
  handle('orbit:sign-in', () => { if (!agent.busy()) return account.signIn() })
  handle('orbit:cancel-sign-in', account.cancelSignIn)
  handle('orbit:disconnect', () => { if (!agent.busy()) return account.disconnect() })
  handle('orbit:models', () => { if (!agent.busy()) return account.refreshModels() })
  handle('orbit:usage', () => shell.openExternal(CHATGPT_USAGE_URL).then(() => true, () => false))
  handle('orbit:stop', (value) => {
    const id = requestId.safeParse(value)
    if (id.success) account.stop(id.data)
  })
  handle('orbit:chat', (value) => {
    if (agent.busy()) return { kind: 'failed', issue: { code: 'agent_busy', message: 'Pause or stop the active task before chatting.' } }
    const request = chatRequest.safeParse(value)
    if (!request.success) {
      return { kind: 'failed', issue: { code: 'invalid_request', message: 'The conversation exceeds the input limits or has an invalid format. Start a new chat and try again.' } }
    }
    return account.chat(request.data, (text) => send('orbit:delta', { id: request.data.id, text }))
  })

  const sendShortcut = (action: BrowserShortcut) => {
    contents.focus()
    send('browser:shortcut', action)
  }
  const browser = await createWorkspace(window, {
    trustedURL, userData: app.getPath('userData'), downloads: app.getPath('downloads'),
    publish: (state) => send('browser:update', state), shortcut: sendShortcut,
  })
  const agent = createAgent({
    procedures: () => createProceduralStore(
      join(app.getPath('userData'), 'procedures.sqlite'),
    ),
    memoryContext: objective =>
      retrieveTaskMemory(app.getPath('userData'), objective),
    provider: agentProvider,
    environment: (scope) => createAgentEnvironment(browser, scope),
    store: appHistory(app.getPath('userData')),
    available(model) {
      const session = account.snapshot()

      if (model === AUTO_MODEL) {
        return !account.chatBusy() && !session.busy && auto.available()
      }
      for (const [id, service] of Object.entries(externalAccounts)) {
        if (model.startsWith(`${id}:`)) {
          return !account.chatBusy() && !session.busy && service.available(model)
        }
      }
      if (isGroqModel(model)) {
        return !account.chatBusy() && !session.busy && groq.available(model)
      }
      return session.sharing && !session.busy && !account.chatBusy() &&
        session.models.some(({ slug }) => slug === model)
    },
    publish: (state) => send('agent:update', state),
  })
  registerAgentIpc(handle, agent)
  const closeMemory = registerMemoryIpc(handle, app.getPath('userData'))
  app.on('before-quit', closeMemory)
  const closeApplications = registerApplicationsIpc(
    handle, app.getPath('userData'),
    provider, () => agent.busy(),
  )
  app.on('before-quit', closeApplications)
  const scheduler = createScheduler({
    root: app.getPath('userData'),
    agent,

    trackedURLs() {
      const applications =
        openApplications(app.getPath('userData'))

      try {
        return applications.list().map(
          application => application.url
        )
      } finally {
        applications.close()
      }
    },
    available(model) {
      const session = account.snapshot()

      if (model === AUTO_MODEL) {
        return !account.chatBusy() && !session.busy && auto.available()
      }
      for (const [id, service] of Object.entries(externalAccounts)) {
        if (model.startsWith(`${id}:`)) {
          return !account.chatBusy() && !session.busy && service.available(model)
        }
      }
      if (isGroqModel(model)) {
        return !account.chatBusy() && !session.busy && groq.available(model)
      }
      return session.sharing && !session.busy && !account.chatBusy() &&
        session.models.some(({ slug }) => slug === model)
    },
  })

  registerSchedulerIpc(
    handle,
    scheduler.store,
    scheduler,
  )

  window.on('close', scheduler.dispose)
  window.on('close', agent.dispose)
  contents.on('render-process-gone', () => {
    const task = agent.snapshot()
    if (task && agent.busy()) agent.command(task.id, 'pause')
  })
  registerBrowserIpc(handle, browser)
  bindShortcuts(contents, sendShortcut)
  window.on('close', browser.dispose)
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) browser.hide()
  })
  contents.on('render-process-gone', browser.hide)

  app.on('before-quit', account.dispose)
  contents.on('render-process-gone', account.dispose)
  await Promise.all([account.initialize(), devURL ? window.loadURL(trustedURL) : window.loadFile(localPage)])

  scheduler.start()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(start).catch(() => {
    console.error('Orbit could not start its desktop window.')
    app.exit(1)
  })
}
