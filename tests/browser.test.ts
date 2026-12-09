import { describe, expect, it } from 'vitest'
import { boundsSchema, controlSchema, toolSchema } from '../src/main/browser/schemas'
import { addressURL, isLoopback, requireWebURL, searchURL } from '../src/main/browser/urls'

describe('browser input policy', () => {
  it.each(['file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,test', 'chrome://settings', 'https://name:secret@example.test'])(
    'blocks %s', (url) => {
      expect(() => requireWebURL(url)).toThrow()
      expect(() => addressURL(url, 'duckduckgo')).toThrow()
    },
  )

  it('distinguishes web addresses and searches without interpolating search parameters', () => {
    expect(addressURL('example.org/docs', 'duckduckgo').href).toBe('https://example.org/docs')
    expect(addressURL('localhost:4179/next', 'duckduckgo').href).toBe('http://localhost:4179/next')
    expect(addressURL('weather in Paris', 'duckduckgo').searchParams.get('q')).toBe('weather in Paris')
    const bing = searchURL('bing', 'dogs & q=cats')
    expect(bing.origin).toBe('https://www.bing.com')
    expect([...bing.searchParams]).toEqual([['q', 'dogs & q=cats']])
  })

  it('recognizes Chromium-normalized loopback forms', () => {
    for (const host of ['127.1', '2130706433', 'localhost.', '[::1]', '[::ffff:127.0.0.1]']) {
      expect(isLoopback(requireWebURL(`http://${host}/`))).toBe(true)
    }
    expect(isLoopback(requireWebURL('https://127.example.test'))).toBe(false)
  })

  it('rejects invalid IPC envelopes, unsupported keys and unbounded actions', () => {
    expect(toolSchema.safeParse({ name: 'browser.observe', args: {} }).success).toBe(true)
    expect(toolSchema.safeParse({ name: 'browser.observe', args: {}, channel: 'orbit:state' }).success).toBe(false)
    expect(toolSchema.safeParse({ name: 'browser.press_key', args: { key: 'Control+L' } }).success).toBe(false)
    expect(toolSchema.safeParse({ name: 'browser.wait', args: { until: 'duration', ms: 99_999 } }).success).toBe(false)
    expect(toolSchema.safeParse({ name: 'browser.click', args: { ref: 'a CSS selector' } }).success).toBe(false)
    expect(boundsSchema.safeParse({ x: -1, y: 0, width: 10, height: 10 }).success).toBe(false)
    expect(controlSchema.safeParse({ action: 'engine', engine: 'custom URL' }).success).toBe(false)
  })
})
