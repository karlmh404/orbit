import { describe, expect, it, vi } from 'vitest'

import { parseDecision } from '../src/main/agent/protocol'

import {
  runBrowseBatch,
  type BrowseBatch,
  type BrowseSnapshot,
} from '../src/main/agent/browse-batch'

import type {
  BrowserElement,
} from '../src/shared/browser'

const HOME = 'https://example.com/'
const CAREERS = HOME + 'careers'
const JOBS = HOME + 'internships'

const signal = new AbortController().signal

function link(
  label: string,
  destination: string,
  id = 1,
): BrowserElement {
  return {
    ref: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1:' +
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:' + id,
    role: 'link',
    label,
    destination,
    disabled: false,
    interaction: 'link',
  }
}

function snapshot(
  id: number,
  url: string,
  elements: BrowserElement[] = [],
  remaining = 20,
): BrowseSnapshot {
  return {
    url,
    remaining,
    fingerprint: url,
    record: {
      id,
      version: id,
      page: {
        url,
        title: 'Test page',
        text: 'Example content',
        elements,
        truncated: false,
      },
    },
  }
}

function decision(
  steps: BrowseBatch['steps'],
): BrowseBatch {
  return {
    kind: 'browse_batch',
    observation: 1,
    steps,
  }
}

describe('General browsing workflows', () => {
  it('resolves each link from the latest observation', async () => {
    let current = snapshot(1, HOME, [
      link('Careers', CAREERS),
    ])

    const execute = vi.fn(async () => {
      current = current.url === HOME
        ? snapshot(2, CAREERS, [
          link('Internships', JOBS, 2),
        ])
        : snapshot(3, JOBS)

      return true
    })

    const result = await runBrowseBatch(
      decision([
        { operation: 'follow', label: 'Careers' },
        { operation: 'follow', label: 'Internships' },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(2)

    expect(execute).toHaveBeenNthCalledWith(1, {
      kind: 'action',
      tool: 'browser.navigate',
      args: { url: CAREERS },
    })

    expect(execute).toHaveBeenNthCalledWith(2, {
      kind: 'action',
      tool: 'browser.navigate',
      args: { url: JOBS },
    })
  })

  it('refuses ambiguous links before navigation', async () => {
    const current = snapshot(1, HOME, [
      link('Careers', CAREERS),
      link('Careers', JOBS, 2),
    ])

    const execute = vi.fn(async () => true)

    const result = await runBrowseBatch(
      decision([
        { operation: 'follow', label: 'Careers' },
        { operation: 'inspect', focus: 'Jobs' },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(0)
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses cross-origin destinations', async () => {
    const current = snapshot(1, HOME, [
      link('Careers', 'https://other.example/jobs'),
    ])

    const execute = vi.fn(async () => true)

    const result = await runBrowseBatch(
      decision([
        { operation: 'follow', label: 'Careers' },
        { operation: 'inspect', focus: 'Jobs' },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(0)
    expect(execute).not.toHaveBeenCalled()
  })

  it('stops after an unexpected redirect', async () => {
    let current = snapshot(1, HOME, [
      link('Careers', CAREERS),
    ])

    const execute = vi.fn(async () => {
      current = snapshot(2, HOME + 'login')
      return true
    })

    const result = await runBrowseBatch(
      decision([
        { operation: 'follow', label: 'Careers' },
        { operation: 'inspect', focus: 'Jobs' },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(0)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(result.reason).toContain('unexpected destination')
  })

  it('stops when scrolling makes no progress', async () => {
    let current = snapshot(1, HOME)

    const execute = vi.fn(async () => {
      current = snapshot(2, HOME)
      return true
    })

    const result = await runBrowseBatch(
      decision([
        { operation: 'scroll', y: 500 },
        { operation: 'scroll', y: 500 },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(0)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(result.reason).toContain('no observable progress')
  })

  it('preserves verified partial progress', async () => {
    let current = snapshot(1, HOME, [
      link('Careers', CAREERS),
    ])

    const execute = vi.fn(async () => {
      current = snapshot(2, CAREERS)
      return true
    })

    const result = await runBrowseBatch(
      decision([
        { operation: 'follow', label: 'Careers' },
        { operation: 'follow', label: 'Missing link' },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(1)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('rejects insufficient action budgets', async () => {
    const current = snapshot(1, HOME, [], 3)
    const execute = vi.fn(async () => true)

    const result = await runBrowseBatch(
      decision([
        { operation: 'inspect', focus: 'Jobs' },
        { operation: 'scroll', y: 300 },
      ]),
      { read: () => current, execute },
      signal,
    )

    expect(result.completed).toBe(0)
    expect(execute).not.toHaveBeenCalled()
  })

  it('rejects unsupported operations at the protocol boundary', () => {
    for (const operation of [
      'submit', 'type', 'click', 'upload', 'javascript',
    ]) {
      expect(parseDecision(JSON.stringify({
        kind: 'browse_batch',
        observation: 1,
        steps: [
          { operation: 'inspect', focus: 'Jobs' },
          { operation },
        ],
      }))).toBeUndefined()
    }
  })

  it('honors cancellation', async () => {
    const controller = new AbortController()
    controller.abort()

    const execute = vi.fn(async () => true)

    await expect(runBrowseBatch(
      decision([
        { operation: 'inspect', focus: 'Jobs' },
        { operation: 'scroll', y: 300 },
      ]),
      { read: () => snapshot(1, HOME), execute },
      controller.signal,
    )).rejects.toThrow()

    expect(execute).not.toHaveBeenCalled()
  })
})
