import { session } from 'electron'
import type { DownloadItem, Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { BrowserState, SearchEngine } from '../../shared/browser'
import { engineSchema } from './schemas'
import { isLoopback, webURL } from './urls'

export async function browserPreferences(directory: string) {
  const file = join(directory, 'browser-settings.json')
  let engine: SearchEngine = 'duckduckgo'
  try {
    const result = engineSchema.safeParse(JSON.parse(await readFile(file, 'utf8')).engine)
    if (result.success) engine = result.data
  } catch { /* First launch or a damaged preference file. */ }
  let pending = Promise.resolve()
  return {
    engine: () => engine,
    setEngine(value: SearchEngine) {
      const save = pending.catch(() => {}).then(async () => {
        const temporary = `${file}.${randomUUID()}.tmp`
        try {
          await writeFile(temporary, JSON.stringify({ engine: value }), { mode: 0o600, flag: 'wx' })
          await rename(temporary, file)
          engine = value
        } finally {
          await rm(temporary, { force: true })
        }
      })
      pending = save
      return save
    },
  }
}

export interface AutomationNetwork {
  allowsNavigation(url: URL): boolean
  allowsRequest(url: URL, method: string, navigation: boolean): boolean
}
export function createBrowserSession(downloadDir: string, trustedURL: string, onDownload: (download: BrowserState['download']) => void,
  partitionName = 'persist:orbit-browser') {
  const partition: Session = session.fromPartition(partitionName)
  let automation: AutomationNetwork | undefined
  const trusted = new URL(trustedURL)
  const localGrants = new Map<number, string>()
  const downloads = new Set<DownloadItem>()
  const reserved = (url: URL) => (isLoopback(url) && url.port === '8787') ||
    (!!trusted.port && isLoopback(url) && url.port === trusted.port)

  partition.webRequest.onBeforeRequest((details, callback) => {
    const url = webURL(details.url)
    if (url) {
      const grant = details.webContentsId === undefined ? undefined : localGrants.get(details.webContentsId)
      const frame = details.frame && webURL(details.frame.url)
      const otherOrigin = details.resourceType !== 'mainFrame' && frame && frame.origin !== url.origin
      const navigating = details.resourceType === 'mainFrame'
      callback({ cancel: (automation && !automation.allowsRequest(url, details.method, navigating)) || reserved(url) || (isLoopback(url) && (url.origin !== grant || !!otherOrigin)) })
      return
    }
    const protocol = details.url.split(':', 1)[0].toLowerCase()
    if (protocol === 'ws' || protocol === 'wss') {
      const socket = webURL(details.url.replace(/^ws/i, 'http'))
      callback({ cancel: !!automation || !socket || isLoopback(socket) })
      return
    }
    callback({ cancel: !['data', 'blob', 'about'].includes(protocol) })
  })
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  partition.setPermissionCheckHandler(() => false)
  partition.setDisplayMediaRequestHandler((_request, callback) => callback({}))
  partition.setDevicePermissionHandler(() => false)
  partition.on('will-download', (event, item) => {
    if (automation) { event.preventDefault(); return }
    const filename = basename(item.getFilename().replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 180)
    const name = filename && filename !== '.' && filename !== '..' ? filename : 'download'
    item.setSaveDialogOptions({ title: 'Save website download', defaultPath: join(downloadDir, name),
      properties: ['showOverwriteConfirmation'] })
    downloads.add(item)
    onDownload({ name, status: 'pending' })
    item.once('done', (_event, status) => {
      downloads.delete(item)
      onDownload({ name, status })
    })
  })

  return {
    partition,
    automated: () => !!automation,
    setAutomation(policy?: AutomationNetwork) { automation = policy },
    allowed(url: URL, ownerId?: number) {
      return (!automation || automation.allowsNavigation(url)) && !reserved(url) && (!isLoopback(url) || (ownerId !== undefined && localGrants.get(ownerId) === url.origin))
    },
    grant(contentsId: number, url: URL) {
      if (reserved(url) || (automation && !automation.allowsNavigation(url))) return false
      if (isLoopback(url)) localGrants.set(contentsId, url.origin)
      else localGrants.delete(contentsId)
      return true
    },
    inherit(child: number, parent: number) {
      const origin = localGrants.get(parent)
      if (origin) localGrants.set(child, origin)
    },
    forget(contentsId: number) { localGrants.delete(contentsId) },
    async clear() {
      for (const item of downloads) item.cancel()
      await partition.clearData()
      await partition.clearAuthCache()
    },
  }
}

export type BrowserSession = ReturnType<typeof createBrowserSession>
