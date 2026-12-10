export type SearchEngine = 'duckduckgo' | 'google' | 'bing'

export interface BrowserTab {
  id: string
  title: string
  url: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error?: string
}

export interface BrowserState {
  tabs: BrowserTab[]
  activeId: string | null
  engine: SearchEngine
  clearing: boolean
  agentLocked?: boolean
  download?: { name: string; status: 'pending' | 'completed' | 'cancelled' | 'interrupted' }
  login?: { id: string; origin: string; realm: string }
}

export interface BrowserBounds { x: number; y: number; width: number; height: number }

export type BrowserInteraction = 'link' | 'prepare' | 'toggle' | 'review' | 'restricted'

export interface BrowserElement {
  ref: string
  role: string
  label: string
  disabled: boolean
  options?: string[]
  interaction?: BrowserInteraction
  preparationMatches?: boolean
  destination?: string
}

export interface AccessibilitySummary {
  landmarks: string[]
  headings: string[]
  controls: Record<string, number>
  matches: { role: string; label: string }[]
  depthLimited: boolean
  scanLimited: boolean
}

export interface ScrollRegion {
  anchorRef: string
  x: number
  y: number
  maxX: number
  maxY: number
}

export interface Observation {
  scrollRegions?: ScrollRegion[]
  accessibility?: AccessibilitySummary
  schemaTypes?: string[]
  url: string
  title: string
  text: string
  elements: BrowserElement[]
  truncated: boolean
  position?: { x: number; y: number }
  obstacle?: { kind: 'cookie' | 'overlay'; rejectRef?: string }
  intervention?: 'authentication' | 'captcha'
}

export type BrowserKey = 'Enter' | 'Tab' | 'Escape' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End' | 'PageUp' | 'PageDown' | 'Backspace' | 'Delete'

type TabTarget = { tabId?: string }
type ElementTarget = TabTarget & { ref: string }

export interface BrowserCommands {
  'browser.navigate': TabTarget & { url: string }
  'browser.search': TabTarget & { query: string }
  'browser.observe': TabTarget & { focus?: string }
  'browser.click': ElementTarget
  'browser.type': ElementTarget & { text: string }
  'browser.select': ElementTarget & { label: string }
  'browser.scroll': TabTarget & { x?: number; y: number; ref?: string }
  'browser.press_key': TabTarget & { key: BrowserKey }
  'browser.screenshot': TabTarget
  'browser.wait': TabTarget & ({ until: 'load' } | { until: 'navigation'; sinceUrl: string } | { until: 'duration'; ms: number })
  'browser.list_tabs': Record<string, never>
  'browser.open_tab': { url?: string; activate?: boolean }
  'browser.switch_tab': { tabId: string }
  'browser.close_tab': { tabId: string }
}

export interface BrowserOutputs {
  'browser.navigate': BrowserTab
  'browser.search': BrowserTab
  'browser.observe': Observation
  'browser.click': { ref: string }
  'browser.type': { ref: string; changed: boolean }
  'browser.select': { ref: string; changed: boolean }
  'browser.scroll': {
    x: number
    y: number
    moved?: boolean
    region?: 'document' | 'nested'
  }
  'browser.press_key': { key: BrowserKey }
  'browser.screenshot': { mimeType: 'image/jpeg'; base64: string; width: number; height: number }
  'browser.wait': BrowserTab
  'browser.list_tabs': Pick<BrowserState, 'tabs' | 'activeId'>
  'browser.open_tab': BrowserTab
  'browser.switch_tab': BrowserTab
  'browser.close_tab': { closedId: string; activeId: string | null }
}

export type BrowserCommand = keyof BrowserCommands
export type BrowserCall<K extends BrowserCommand = BrowserCommand> = {
  [Name in K]: { name: Name; args: BrowserCommands[Name] }
}[K]

export type BrowserErrorCode = 'invalid_arguments' | 'blocked_url' | 'tab_missing' | 'tab_limit' |
  'page_unavailable' | 'stale_reference' | 'not_interactive' | 'unsupported_element' | 'ambiguous_option' |
  'navigation_failed' | 'cancelled' | 'timeout' | 'busy' | 'browser_error'

export type BrowserResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: BrowserErrorCode; message: string } }

export type BrowserControl =
  | { action: 'address'; address: string }
  | { action: 'back' | 'forward' | 'reload' | 'stop' | 'clear' }
  | { action: 'zoom'; direction: 'in' | 'out' | 'reset' }
  | { action: 'engine'; engine: SearchEngine }
  | { action: 'login'; id: string; credentials?: { username: string; password: string } }

export type BrowserShortcut = 'address' | 'settings' | 'next-tab' | 'previous-tab' | 'new-tab' | 'close-tab' | 'reload' | 'back' | 'forward' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'stop'

export interface BrowserAPI {
  state(): Promise<BrowserState>
  execute<K extends BrowserCommand>(call: BrowserCall<K>): Promise<BrowserResult<BrowserOutputs[K]>>
  control(command: BrowserControl): Promise<BrowserResult<null>>
  bounds(bounds: BrowserBounds | null): Promise<void>
  onState(listener: (state: BrowserState) => void): () => void
  onShortcut(listener: (shortcut: BrowserShortcut) => void): () => void
}
