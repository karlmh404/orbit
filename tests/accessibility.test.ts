import { describe, it, expect } from 'vitest'
import {
  summarizeAccessibility,
  readAccessibility,
} from '../src/main/browser/accessibility'

const node = (
  role: string,
  name: string,
  extra: object = {},
) => ({
  ignored: false,
  role: { value: role },
  name: { value: name },
  ...extra,
})

describe('Native accessibility perception', () => {
  it('extracts landmarks and headings', () => {
    const result = summarizeAccessibility([
      node('main', ''),
      node('heading', 'Internship opportunities'),
    ])

    expect(result.landmarks).toContain('main')
    expect(result.headings)
      .toContain('Internship opportunities')
  })

  it('finds accented accessible labels', () => {
    const result = summarizeAccessibility([
      node('button', 'Voir les opportunités'),
      node('button', 'Other action'),
    ], 'Voir les opportunites')

    expect(result.matches[0]?.label)
      .toBe('Voir les opportunités')
  })

  it('does not expose raw private field values', () => {
    const result = summarizeAccessibility([
      node('textbox', 'Email', {
        value: { value: 'private-test-value' },
        description: { value: 'private-description' },
        backendDOMNodeId: 12345,
      }),
    ], 'Email')

    const text = JSON.stringify(result)

    expect(text).not.toContain('private-test-value')
    expect(text).not.toContain('private-description')
    expect(text).not.toContain('12345')
  })

  it('ignores hidden accessibility nodes', () => {
    const result = summarizeAccessibility([
      node('button', 'Apply', { ignored: true }),
    ], 'Apply')

    expect(result.matches).toEqual([])
  })

  it('bounds large observations', () => {
    const result = summarizeAccessibility(
      Array.from({ length: 2000 }, (_, i) =>
        node('button', `Opportunity ${i}`)
      ),
      'Opportunity',
    )

    expect(result.matches.length).toBeLessThanOrEqual(4)
    expect(result.scanLimited).toBe(true)
  })

  it('handles unsupported accessibility commands', async () => {
    expect(await readAccessibility(
      async () => {
        throw new Error('Unsupported')
      },
      'Apply',
      new AbortController().signal,
      Date.now() + 2000,
    )).toBeUndefined()
  })

  it('honors cancellation', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(readAccessibility(
      async () => ({ nodes: [] }),
      'Apply',
      controller.signal,
      Date.now() + 2000,
    )).rejects.toThrow()
  })

  it('skips inspection when no time remains', async () => {
    let calls = 0

    await readAccessibility(
      async () => {
        calls++
        return { nodes: [] }
      },
      'Apply',
      new AbortController().signal,
      Date.now(),
    )

    expect(calls).toBe(0)
  })
})
