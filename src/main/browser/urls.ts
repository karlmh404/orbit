import type { SearchEngine } from '../../shared/browser'
import { BrowserFault } from './errors'

const searchEndpoints = {
  duckduckgo: ['https://duckduckgo.com/', 'q'],
  google: ['https://www.google.com/search', 'q'],
  bing: ['https://www.bing.com/search', 'q'],
} as const

export function webURL(input: string): URL | undefined {
  try {
    const url = new URL(input)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch { /* Invalid URL. */ }
}

export function requireWebURL(input: string): URL {
  const url = webURL(input)
  if (!url) throw new BrowserFault('blocked_url', 'Enter an HTTP or HTTPS address without embedded credentials.')
  return url
}

export function isLoopback(url: URL): boolean {
  const host = url.hostname.replace(/\.$/, '')
  return host === 'localhost' || host.endsWith('.localhost') || /^127(?:\.\d+){3}$/.test(host) ||
    host === '0.0.0.0' || ['[::1]', '[::]', '[::ffff:0:0]'].includes(host) || host.startsWith('[::ffff:7f')
}

export function searchURL(engine: SearchEngine, query: string): URL {
  const [endpoint, param] = searchEndpoints[engine]
  const url = new URL(endpoint)
  url.searchParams.set(param, query)
  return url
}

export function addressURL(input: string, engine: SearchEngine): URL {
  const value = input.trim()
  const hasSpace = /\s/.test(value)
  const hostLike = /^(?:localhost|\[[a-f\d:]+\]|(?:[^\s./:@]+\.)+[^\s./:@]+)(?::\d+)?(?:[/?#]|$)/i.test(value)
  if (!hasSpace && hostLike) {
    const local = /^(?:localhost|127\.|\[::1\])/i.test(value)
    return requireWebURL(`${local ? 'http' : 'https'}://${value}`)
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('//')) return requireWebURL(value)
  return searchURL(engine, value)
}
