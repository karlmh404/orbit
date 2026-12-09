import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHATGPT_USAGE_URL, createChatGPT } from '@siwc/local'
import { createAccount } from './account'
import { credentialEncryption } from './credentials'
import { chatGPTProvider } from './model-provider'
import { chatRequest, requestId } from './requests'

app.setName('Orbit')
// Chromium does not auto-select Secret Service on Hyprland.
if (process.platform === 'linux' && process.env.XDG_CURRENT_DESKTOP?.toLowerCase().split(':').includes('hyprland') &&
    !app.commandLine.hasSwitch('password-store')) {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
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

  const window = new BrowserWindow({
    title: 'Orbit',
    width: 1120, height: 760,
    minWidth: 620, minHeight: 540,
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
  const account = createAccount(client, chatGPTProvider(client), encryption.isAvailable,
    (state) => send('orbit:account', state))

  function handle(channel: string, run: (value: unknown) => unknown) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, value: unknown) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame?.url !== trustedURL) throw new Error('Untrusted Orbit request.')
      return run(value)
    })
  }
  handle('orbit:state', account.snapshot)
  handle('orbit:sign-in', account.signIn)
  handle('orbit:cancel-sign-in', account.cancelSignIn)
  handle('orbit:disconnect', account.disconnect)
  handle('orbit:models', account.refreshModels)
  handle('orbit:usage', () => shell.openExternal(CHATGPT_USAGE_URL).then(() => true, () => false))
  handle('orbit:stop', (value) => {
    const id = requestId.safeParse(value)
    if (id.success) account.stop(id.data)
  })
  handle('orbit:chat', (value) => {
    const request = chatRequest.safeParse(value)
    if (!request.success) {
      return { kind: 'failed', issue: { code: 'invalid_request', message: 'The conversation exceeds the input limits or has an invalid format. Start a new chat and try again.' } }
    }
    return account.chat(request.data, (text) => send('orbit:delta', { id: request.data.id, text }))
  })

  app.on('before-quit', account.dispose)
  contents.on('render-process-gone', account.dispose)
  await Promise.all([account.initialize(), devURL ? window.loadURL(trustedURL) : window.loadFile(localPage)])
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
