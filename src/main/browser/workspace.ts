import type { BrowserWindow } from 'electron'
import { pageAction } from './cdp'
import { openDocuments } from '../memory/documents'
import { safePDFName } from '../memory/export'
import type { BrowserControl, BrowserResult, BrowserShortcut, BrowserState } from '../../shared/browser'
import { BrowserFault, failure } from './errors'
import { browserNavigation } from './navigation'
import { browserPreferences, createBrowserSession } from './session'
import { createTabs } from './tabs'
import { createBrowserTools } from './tools'
import { addressURL, requireWebURL, webURL } from './urls'

export async function createWorkspace(window: BrowserWindow, config: {
  userData: string
  downloads: string
  trustedURL: string
  publish: (state: BrowserState) => void
  shortcut: (action: BrowserShortcut) => void
}) {
  const prefs = await browserPreferences(config.userData)
  let download: BrowserState['download']
  let clearing = false
  let disposed = false
  const session = createBrowserSession(config.downloads, config.trustedURL, (next) => {
    download = next
    publish()
  })
  const tabs = createTabs(window, session, publish, config.shortcut)
  const tools = createBrowserTools(tabs, prefs.engine)
  const agentSession = createBrowserSession(config.downloads, config.trustedURL, () => {}, 'orbit-agent-browser')
  let agentLocked = false
  const zooms = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200]
  function state(): BrowserState {
    return { ...tabs.list(), agentLocked, engine: prefs.engine(), clearing, download, login: tabs.login() }
  }
  function publish() {
    if (!disposed) config.publish(state())
  }

  async function control(command: BrowserControl): Promise<BrowserResult<null>> {
    try {
      if (clearing) throw new BrowserFault('busy', 'Orbit is clearing website data.')
      switch (command.action) {
        case 'engine':
          await prefs.setEngine(command.engine)
          break
        case 'clear':
          clearing = true
          tools.cancelAll()
          publish()
          try {
            await tabs.reset(async () => { await Promise.all([session.clear(), agentSession.clear()]) })
          } finally {
            clearing = false
            download = undefined
            publish()
          }
          break
        case 'login':
          tabs.answerLogin(command.id, command.credentials)
          break
        case 'address': {
          const result = await tools.address(addressURL(command.address, prefs.engine()))
          if (!result.ok) return result
          break
        }
        case 'zoom': {
          const tab = tabs.get()
          const value = tabs.describe(tab).zoom
          const next = command.direction === 'reset' ? 100 : command.direction === 'in'
            ? zooms.find((zoom) => zoom > value) ?? zooms.at(-1)!
            : zooms.findLast((zoom) => zoom < value) ?? zooms[0]
          tab.contents.setZoomFactor(next / 100)
          break
        }
        default: {
          const tab = tabs.get()
          const history = tab.contents.navigationHistory
          if (command.action === 'back' || command.action === 'forward') {
            const index = history.getActiveIndex() + (command.action === 'back' ? -1 : 1)
            const destination = webURL(history.getEntryAtIndex(index)?.url ?? '')
            if (destination && !tab.security.grant(tab.contents.id, destination)) {
              throw new BrowserFault('blocked_url', 'This history entry points to an Orbit service.')
            }
          }
          tools.cancel(tab.id)
          if (browserNavigation(tab, command.action) === 'retry') {
            const result = await tools.address(requireWebURL(tab.address))
            if (!result.ok) return result
          }
        }
      }
      publish()
      return { ok: true, value: null }
    } catch (error) { return failure(error) }
  }

  tabs.create()
  window.on('resize', tabs.layout)
  return {
    state, execute: tools.execute, control,
    agent: {
      execute: tools.execute,

      async attachCV(input: {
        tabId: string
        ref: string
        origin: string
        documentId: string
        sha256: string
      }, signal: AbortSignal) {
        signal.throwIfAborted()

        const tab = tabs.get(input.tabId)

        if (
          !agentLocked ||
          tab.security !== agentSession ||
          tabs.list().activeId !== tab.id ||
          new URL(tab.address).origin !== input.origin
        ) {
          throw new BrowserFault(
            'not_interactive',
            'The approved application tab is unavailable.'
          )
        }

        const library = openDocuments(config.userData)
        let pdf: ReturnType<typeof library.readPDF>

        try {
          pdf = library.readPDF(input.documentId)
        } finally {
          library.close()
        }

        if (
          pdf.sha256 !== input.sha256 ||
          pdf.content.length > 5 * 1024 * 1024
        ) {
          throw new BrowserFault(
            'invalid_arguments',
            'The selected PDF changed or exceeds 5 MB.'
          )
        }

        signal.throwIfAborted()

        const result = await pageAction<{
          attached: boolean
        }>(
          tab,
          'attach_cv',
          {
            ref: input.ref,
            agent: 'application_attachment',
            attachment: {
              origin: input.origin,
              name: safePDFName(pdf.name),
              base64: pdf.content.toString('base64'),
              size: pdf.content.length,
            },
          },
          signal,
          Date.now() + 8000,
        )

        return result.attached === true
      },
      open: () => tools.openAgentTab(agentSession),
      lock(policy?: import('./session').AutomationNetwork) {
        agentLocked = !!policy
        agentSession.setAutomation(policy)
        publish()
      },
      reset: async () => {
        for (const tab of tabs.list().tabs) {
          if (tabs.get(tab.id).security === agentSession) tabs.close(tab.id)
        }
        await agentSession.clear()
      },
    },
    bounds: tabs.setBounds,
    hide: tabs.clearBounds,
    dispose() {
      disposed = true
      tools.cancelAll()
      window.off('resize', tabs.layout)
      tabs.dispose()
    },
  }
}
