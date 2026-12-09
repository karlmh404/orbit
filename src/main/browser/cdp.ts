import { randomUUID } from 'node:crypto'
import type { BrowserKey, BrowserResult } from '../../shared/browser'
import { BrowserFault } from './errors'
import { createPageWorld } from './page-world'
import type { Tab } from './tabs'

export type PagePolicy = 'application_attachment' | 'application_prepare' | 'observe' | 'cookie_reject' | 'prepare' | 'toggle' | 'link' | 'fixture' | 'approved'

interface World { revision: number; objectId: string }
const worlds = new WeakMap<Tab, World>()
const codes: Record<BrowserKey, number> = {
  Enter: 13, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Home: 36, End: 35, PageUp: 33, PageDown: 34, Backspace: 8, Delete: 46,
}

export function requirePage(tab: Tab) {
  if (!tab.address || tab.error || tab.login || tab.contents.isLoadingMainFrame() || tab.contents.isCrashed()) {
    throw new BrowserFault('page_unavailable', 'Wait for a web page to finish loading in this tab.')
  }
}

function debuggerFor(tab: Tab) {
  const debuggerAPI = tab.contents.debugger
  if (!debuggerAPI.isAttached()) {
    debuggerAPI.attach('1.3')
    worlds.delete(tab)
  }
  return debuggerAPI
}

export async function pageAction<T>(tab: Tab, action: string,
  payload: { tabId?: string; ref?: string; text?: string; label?: string; x?: number; y?: number; attachment?: {
    origin: string
    name: string
    base64: string
    size: number
  }; agent?: PagePolicy }, signal: AbortSignal, deadline: number): Promise<T> {
  const revision = tab.revision
  if (payload.ref && !payload.ref.startsWith(`${tab.id}:${revision}:`)) {
    throw new BrowserFault('stale_reference', 'This reference belongs to a different tab or document. Observe the page again.')
  }
  requirePage(tab)
  const debuggerAPI = debuggerFor(tab)
  const assertCurrent = () => {
    signal.throwIfAborted()
    if (tab.contents.isDestroyed()) throw new BrowserFault('tab_missing', 'The tab is no longer open.')
    if (tab.revision !== revision) throw new BrowserFault('stale_reference', 'The page navigated. Observe it again.')
  }
  let world = worlds.get(tab)
  if (world?.revision !== revision) {
    if (world) void debuggerAPI.sendCommand('Runtime.releaseObject', { objectId: world.objectId }).catch(() => {})
    worlds.delete(tab)
    const { frameTree } = await debuggerAPI.sendCommand('Page.getFrameTree')
    assertCurrent()
    const { executionContextId } = await debuggerAPI.sendCommand('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id, worldName: 'orbit-browser-tools',
    })
    assertCurrent()
    const prefix = `${tab.id}:${revision}:${randomUUID()}`
    const { result } = await debuggerAPI.sendCommand('Runtime.evaluate', {
      contextId: executionContextId, expression: `(${createPageWorld.toString()})(${JSON.stringify(prefix)})`,
    })
    assertCurrent()
    if (typeof result?.objectId !== 'string') throw new BrowserFault('page_unavailable', 'Could not inspect this document.')
    world = { revision, objectId: result.objectId }
    worlds.set(tab, world)
  }

  assertCurrent()
  let reply
  try {
    reply = await debuggerAPI.sendCommand('Runtime.callFunctionOn', {
      objectId: world.objectId,
      functionDeclaration: 'function(action, payload, deadline) { return this.run(action, payload, deadline); }',
      arguments: [{ value: action }, { value: payload }, { value: deadline }],
      returnByValue: true,
    })
  } catch (error) {
    assertCurrent()
    throw error
  }
  signal.throwIfAborted()
  // An intentional click can navigate immediately. Do not retry an uncertain click.
  const result = reply.result?.value as BrowserResult<T> | undefined
  if (!result) {
    assertCurrent()
    throw new BrowserFault('page_unavailable', 'Chromium did not return a result for the operation.')
  }
  if (action === 'observe') assertCurrent()
  if (!result.ok) throw new BrowserFault(result.error.code, result.error.message)
  return result.value
}

export async function pressKey(tab: Tab, key: BrowserKey, signal: AbortSignal) {
  requirePage(tab)
  signal.throwIfAborted()
  if (!tab.view.getVisible()) {
    throw new BrowserFault('page_unavailable', 'Show this tab in the browser workspace before sending a key.')
  }
  const revision = tab.revision
  const debuggerAPI = debuggerFor(tab)
  const event = { key, code: key, windowsVirtualKeyCode: codes[key] }
  const commands = key === 'Backspace' ? ['deleteBackward'] : key === 'Delete' ? ['deleteForward'] : undefined
  tab.contents.focus()
  await debuggerAPI.sendCommand('Page.bringToFront')
  // CDP input targets Chromium, while Wayland focus notifications arrive
  // independently. Scope focus emulation to this input on the visible tab.
  await debuggerAPI.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  try {
    signal.throwIfAborted()
    if (!tab.view.getVisible() || tab.revision !== revision) {
      throw new BrowserFault('page_unavailable', 'The visible page changed before the key could be sent.')
    }
    await debuggerAPI.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyDown', ...(commands ? { commands } : {}) })
    if (!tab.contents.isDestroyed() && tab.revision === revision) {
      await debuggerAPI.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
    }
    return { key }
  } finally {
    if (!tab.contents.isDestroyed()) {
      await debuggerAPI.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {})
    }
  }
}

export async function screenshot(tab: Tab, signal: AbortSignal) {
  requirePage(tab)
  const revision = tab.revision
  const image = await tab.contents.capturePage(undefined, { stayHidden: true })
  signal.throwIfAborted()
  if (tab.revision !== revision) throw new BrowserFault('page_unavailable', 'The page changed while capturing its viewport.')
  if (image.isEmpty()) throw new BrowserFault('page_unavailable', 'This tab has no rendered viewport to capture.')
  const dimensions = image.getSize()
  const scale = Math.min(1, 1280 / dimensions.width, 900 / dimensions.height)
  const result = scale < 1 ? image.resize({ width: Math.max(1, Math.round(dimensions.width * scale)) }) : image
  return { mimeType: 'image/jpeg' as const, base64: result.toJPEG(72).toString('base64'), ...result.getSize() }
}
