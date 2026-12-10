import { isIP } from 'node:net'
import type { AgentRisk } from '../../shared/agent'
import type { BrowserElement } from '../../shared/browser'
import type { AutomationNetwork } from '../browser/session'
import { isLoopback, webURL } from '../browser/urls'
import type { PagePolicy } from '../browser/cdp'
import { clean, sourceURL } from './redact'
import type { StartInput } from './protocol'

export interface Authorization {
  kind: 'allow' | 'deny' | 'pause' | 'review'
  risk: AgentRisk
  message: string
  pagePolicy?: PagePolicy
}

export function createScope(input: StartInput) {
  const localOrigins = new Set((input.objective.match(/https?:\/\/[^\s<>"'\x60]+/gi) ?? [])
    .map((match) => webURL(match.replace(/[),.;!?]+$/, '')))
    .filter((url): url is URL => !!url && isLoopback(url)).map((url) => url.origin))
  const allowedHosts = new Set(input.allowedHosts)
  const publicHost = (url: URL) => {
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (isLoopback(url) || !host.includes('.') || /\.(?:local|internal|lan|home)$/i.test(host)) return false
    if (isIP(host) === 6) return false
    return !/^(?:0\.|10\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|198\.(?:18|19)\.|22[4-9]\.|23\d\.|24\d\.|25\d\.)/.test(host)
  }
  const allowsNavigation = (url: URL) => localOrigins.has(url.origin) ||
    (publicHost(url) && (!allowedHosts.size || allowedHosts.has(url.hostname)))
  let submissionOrigin: string | undefined
  let preparationOrigin: string | undefined
  const network: AutomationNetwork = {
    allowsNavigation,
    allowsRequest(url, method, navigation) {
      if (navigation && !allowsNavigation(url)) return false
      if (!publicHost(url) && !localOrigins.has(url.origin)) return false
      if (preparationOrigin && !navigation && url.origin !== preparationOrigin) return false
      return method === 'GET' || method === 'HEAD' || url.origin === submissionOrigin
    },
  }
  return {
    network,
    allowsNavigation,
    prepare(origin: string) { preparationOrigin = origin },
    allowSubmission(origin?: string) { submissionOrigin = origin },
    explicitlyLocal(url: string) { return localOrigins.has(sourceURL(url)) },
  }
}

export function authorize(input: {
  tool: string
  args: Record<string, unknown>
  risk: AgentRisk
  objective: string
  element?: BrowserElement
  url?: string
  local: boolean
}): Authorization {
  const { tool, args, risk, element, objective } = input

  if (
    tool === 'browser.scroll' &&
    args.ref !== undefined &&
    (!element || element.ref !== args.ref)
  ) {
    return {
      kind: 'deny',
      risk,
      message: 'Use a scroll anchor from the latest observation.',
    }
  }
  if (tool === 'browser.screenshot' || tool === 'browser.press_key') {
    return { kind: 'pause', risk: 'sensitive', message: 'This action needs manual browser interaction. Pause, perform it yourself, and resume.' }
  }
  if (typeof args.query === 'string' && (clean(args.query, 2048).includes('[redacted]') || args.query.length > 300)) {
    return { kind: 'deny', risk: 'sensitive', message: 'The search query may contain private information. Use a short public search query.' }
  }
  if (['browser.click', 'browser.type', 'browser.select'].includes(tool)) {
    if (!element || element.disabled) {
      return { kind: 'deny', risk, message: 'The element is missing, disabled or stale. Use references from the latest observation.' }
    }
    if (element.interaction === 'restricted') {
      return { kind: 'pause', risk: 'irreversible', message: 'A sensitive or potentially irreversible page control needs your manual review.' }
    }
    if (tool === 'browser.type' || tool === 'browser.select') {
      if (element.interaction !== 'prepare') {
        return { kind: 'deny', risk, message: 'This control is not eligible for routine form preparation.' }
      }
      if (tool === 'browser.type' && (typeof args.text !== 'string' || args.text.length > 300 ||
          !objective.includes(args.text) || clean(args.text, 300).includes('[redacted]'))) {
        return { kind: 'pause', risk: 'sensitive', message: 'Form text needs to be explicitly supplied in the objective and suitable for disclosure to this site.' }
      }
      return { kind: 'allow', risk: 'reversible', message: 'Prepare a form field.', pagePolicy: 'prepare' }
    }
    if (element.interaction === 'toggle') {
      return { kind: 'allow', risk: 'reversible', message: 'Toggle a native browser control.', pagePolicy: 'toggle' }
    }
    if (element.interaction === 'link') {
      return { kind: 'allow', risk: 'read_only', message: 'Follow a link.', pagePolicy: 'link' }
    }
    if (input.local && input.url === 'http://127.0.0.1:4179/' && element.label === 'Apply locally' && element.role === 'button') {
      return { kind: 'allow', risk: 'reversible', message: 'Apply the local fixture values.', pagePolicy: 'fixture' }
    }
    return { kind: 'review', risk: 'submission', message: `Activate “${clean(element.label, 120) || 'unlabelled control'}”. This may send information to the website.`, pagePolicy: 'approved' }
  }
  // Deny by default for new tools with a higher risk until a trusted policy
  // explicitly describes how to authorize them.
  if (risk === 'submission' || risk === 'sensitive' || risk === 'irreversible') {
    return { kind: 'deny', risk, message: 'This operation has no authorized policy.' }
  }
  return { kind: 'allow', risk, message: 'Run browser tool.', pagePolicy: tool === 'browser.observe' ? 'observe' : undefined }
}
