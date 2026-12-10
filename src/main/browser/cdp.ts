import { withAgentMouseEvent } from './input-gate'
import { randomUUID } from 'node:crypto'
import type { BrowserKey, BrowserResult } from '../../shared/browser'
import { BrowserFault } from './errors'
import { createPageWorld } from './page-world'
import {
  dispatchNativeClick,
  readClickPoint,
} from './native-click'
import { readAccessibility } from './accessibility'
import type { Observation } from '../../shared/browser'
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
  payload: { tabId?: string; focus?: string; ref?: string; text?: string; label?: string; x?: number; y?: number; attachment?: {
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
  const useNativeClick =
    action === 'click' &&
    (
      payload.agent === 'approved' ||
      payload.agent === 'toggle' ||
      payload.agent === 'cookie_reject' ||
      payload.agent === 'fixture'
    )

  const useNativeType =
    action === 'type' &&
    payload.agent === 'prepare' &&
    typeof payload.text === 'string' &&
    payload.text.length > 0 &&
    !/[\r\n]/.test(payload.text)

  if (useNativeType && !tab.view.getVisible()) {
    throw new BrowserFault(
      'page_unavailable',
      'Show the agent tab before sending native text.',
    )
  }

  const runtimePayload = useNativeClick
    ? { ...payload, nativeClick: 'prepare' }
    : useNativeType
      ? { ...payload, nativeType: 'prepare' }
      : payload

  let reply
  try {
    reply = await debuggerAPI.sendCommand('Runtime.callFunctionOn', {
      objectId: world.objectId,
      functionDeclaration: 'function(action, payload, deadline) { return this.run(action, payload, deadline); }',
      arguments: [
        { value: action },
        { value: runtimePayload },
        { value: deadline },
      ],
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

  if (
    useNativeType &&
    (result.value as {
      nativeText?: boolean
    } | undefined)?.nativeText === true
  ) {
    const objectId = world.objectId

    const assertReady = () => {
      assertCurrent()
      requirePage(tab)

      if (
        Date.now() >= deadline ||
        !tab.view.getVisible()
      ) {
        throw new BrowserFault(
          'page_unavailable',
          'The visible document changed during text input.',
        )
      }
    }

    async function stage(
      nativeType: 'verify' | 'finish',
    ): Promise<T> {
      assertReady()

      const reply = await debuggerAPI.sendCommand(
        'Runtime.callFunctionOn',
        {
          objectId,
          functionDeclaration:
            'function(action, payload, deadline) { return this.run(action, payload, deadline); }',
          arguments: [
            { value: 'type' },
            { value: { ...payload, nativeType } },
            { value: deadline },
          ],
          returnByValue: true,
        },
      )

      assertReady()

      const checked = reply.result?.value as
        BrowserResult<T> | undefined

      if (!checked) {
        throw new BrowserFault(
          'page_unavailable',
          'Could not verify the native input target.',
        )
      }

      if (!checked.ok) {
        throw new BrowserFault(
          checked.error.code,
          checked.error.message,
        )
      }

      return checked.value
    }

    assertReady()
    tab.contents.focus()

    await debuggerAPI.sendCommand('Page.bringToFront')

    assertReady()

    try {
      await debuggerAPI.sendCommand(
        'Emulation.setFocusEmulationEnabled',
        { enabled: true },
      )

      const verified = await stage('verify')

      if (
        (verified as {
          nativeText?: boolean
        } | undefined)?.nativeText !== true
      ) {
        throw new BrowserFault(
          'stale_reference',
          'The target no longer accepts native text.',
        )
      }

      assertReady()

      // One Chromium input operation for the complete
      // string. No clipboard access or per-character loop.
      await debuggerAPI.sendCommand(
        'Input.insertText',
        { text: payload.text! },
      )

      // Return the existing verified form receipt.
      // Never replay an uncertain insertion.
      return await stage('finish')

    } finally {
      if (!tab.contents.isDestroyed()) {
        await debuggerAPI.sendCommand(
          'Emulation.setFocusEmulationEnabled',
          { enabled: false },
        ).catch(() => {})
      }
    }
  }

  if (useNativeClick) {
    const rawPoint = readClickPoint(result.value)

    const useElectronPointer =
      process.env.ORBIT_NATIVE_POINTER === 'electron' ||
      (
        process.env.ORBIT_NATIVE_POINTER !== 'cdp' &&
        process.platform === 'linux' &&
        (
          process.env.XDG_SESSION_TYPE === 'wayland' ||
          !!process.env.WAYLAND_DISPLAY
        )
      )

    const zoom = tab.contents.getZoomFactor()

    const point = useElectronPointer
      ? {
          x: Math.round(rawPoint.x * zoom) / zoom,
          y: Math.round(rawPoint.y * zoom) / zoom,
        }
      : rawPoint
    const objectId = world.objectId

    const assertReady = () => {
      assertCurrent()
      requirePage(tab)

      if (
        Date.now() >= deadline ||
        !tab.view.getVisible()
      ) {
        throw new BrowserFault(
          'page_unavailable',
          'The native click requires a current visible page.',
        )
      }
    }

    async function settlePointerFrame() {
      assertReady()

      const response = await debuggerAPI.sendCommand(
        'Runtime.callFunctionOn',
        {
          objectId,

          functionDeclaration: `function() {
            return new Promise(resolve => {
              const timer = setTimeout(
                () => resolve(false), 350
              )

              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  clearTimeout(timer)
                  resolve(true)
                })
              })
            })
          }`,

          awaitPromise: true,
          returnByValue: true,
        },
      )

      assertReady()

      if (response.result?.value !== true) {
        throw new BrowserFault(
          'page_unavailable',
          'Chromium did not settle the pointer target.'
        )
      }
    }

    assertReady()
    tab.contents.focus()

    await debuggerAPI.sendCommand('Page.bringToFront')

    assertReady()

    try {
      await debuggerAPI.sendCommand(
        'Emulation.setFocusEmulationEnabled',
        { enabled: true },
      )

      assertReady()

      // Let scrolling and focus changes reach
      // Chromium's rendering pipeline.
      await settlePointerFrame()

      await dispatchNativeClick(
        point,

        async event => {
          assertReady()

          const type =
            event.type === 'mouseMoved'
              ? 'mouseMove'
              : event.type === 'mousePressed'
                ? 'mouseDown'
                : 'mouseUp'

          const expected = {
            type,
            x: Math.round(event.x * zoom),
            y: Math.round(event.y * zoom),
            ...(type !== 'mouseMove'
              ? { button: 'left' as const }
              : {}),
          } as const

          if (
            process.env.ORBIT_POINTER_DIAGNOSTICS === '1'
          ) {
            console.log(
              '[Orbit mouse dispatch]',
              useElectronPointer ? 'Electron' : 'CDP',
              JSON.stringify(expected),
            )
          }

          await withAgentMouseEvent(
            tab.contents,
            expected,
            async () => {
              if (!useElectronPointer) {
                await debuggerAPI.sendCommand(
                  'Input.dispatchMouseEvent',
                  event,
                )
                return
              }

              tab.contents.sendInputEvent({
                type,
                x: expected.x,
                y: expected.y,
                ...(type !== 'mouseMove'
                  ? {
                      button: 'left' as const,
                      clickCount: 1,
                    }
                  : {}),
              })

              // Electron queues input asynchronously.
              // Keep this single-event permit active
              // until the renderer has processed a frame.
              await settlePointerFrame()
            },
          )
        },

        assertReady,

        async () => {
          // Hover may change the rendered target.
          await settlePointerFrame()

          const checked = await debuggerAPI.sendCommand(
            'Runtime.callFunctionOn',
            {
              objectId,
              functionDeclaration:
                'function(action, payload, deadline) { return this.run(action, payload, deadline); }',
              arguments: [
                { value: 'click' },
                { value: {
                  ...payload,
                  ...point,
                  nativeClick: 'verify',
                } },
                { value: deadline },
              ],
              returnByValue: true,
            },
          )

          assertReady()

          const verification = checked.result?.value as
            BrowserResult<unknown> | undefined

          if (!verification) {
            throw new BrowserFault(
              'page_unavailable',
              'Could not revalidate the native click target.',
            )
          }

          if (!verification.ok) {
            throw new BrowserFault(
              verification.error.code,
              verification.error.message,
            )
          }

          const confirmed = readClickPoint(
            verification.value,
          )

          if (
            confirmed.x !== point.x ||
            confirmed.y !== point.y
          ) {
            throw new BrowserFault(
              'stale_reference',
              'The click position changed.',
            )
          }
        },

        () => !tab.contents.isDestroyed() &&
          tab.revision === revision &&
          tab.view.getVisible(),
      )

      signal.throwIfAborted()

      if (
        !tab.contents.isDestroyed() &&
        tab.revision === revision &&
        !tab.contents.isLoadingMainFrame()
      ) {
        if (useElectronPointer) {
          await settlePointerFrame()
        }

        const response = await debuggerAPI.sendCommand(
          'Runtime.callFunctionOn',
          {
            objectId,
            functionDeclaration:
              'function() { return this.takeNativeClickReceipt(); }',
            returnByValue: true,
          },
        )

        const receipt = response.result?.value as {
          pressed?: boolean
          released?: boolean
          clicked?: boolean
        } | undefined

        if (
          tab.revision === revision &&
          !tab.contents.isLoadingMainFrame() &&
          !receipt?.clicked
        ) {
          throw new BrowserFault(
            'not_interactive',
            'Native click delivery could not be verified (' +
            (useElectronPointer ? 'Electron' : 'CDP') +
            '). ' +
            'Press: ' + Boolean(receipt?.pressed) +
            ', release: ' + Boolean(receipt?.released) +
            '. Outcome uncertain; observe before continuing.',
          )
        }
      }

    } finally {
      if (!tab.contents.isDestroyed()) {
        await debuggerAPI.sendCommand(
          'Emulation.setFocusEmulationEnabled',
          { enabled: false },
        ).catch(() => {})
      }
    }

    signal.throwIfAborted()

    // Preserve the existing browser.click result contract.
    return { ref: payload.ref } as T
  }

  if (
    action === 'observe' &&
    payload.agent === 'observe' &&
    payload.focus
  ) {
    const observation = result.value as Observation

    if (!observation.intervention && !observation.obstacle) {
      const accessibility = await readAccessibility(
        () => debuggerAPI.sendCommand(
          'Accessibility.getFullAXTree',
          { depth: 8 },
        ),
        payload.focus,
        signal,
        deadline,
      )

      assertCurrent()

      if (accessibility) {
        observation.accessibility = accessibility
      }
    }
  }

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
