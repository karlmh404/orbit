import { describe, expect, it } from 'vitest'
import { toolSchema } from '../src/main/browser/schemas'

describe('Focused observation arguments', () => {
  it('preserves ordinary observations', () => {
    expect(toolSchema.safeParse({
      name: 'browser.observe',
      args: {},
    }).success).toBe(true)
  })

  it('accepts a focused French label', () => {
    expect(toolSchema.safeParse({
      name: 'browser.observe',
      args: { focus: 'Déposer ma candidature' },
    }).success).toBe(true)
  })

  it('rejects oversized focus requests', () => {
    expect(toolSchema.safeParse({
      name: 'browser.observe',
      args: { focus: 'x'.repeat(161) },
    }).success).toBe(false)
  })

  it('rejects empty focus requests', () => {
    expect(toolSchema.safeParse({
      name: 'browser.observe',
      args: { focus: '   ' },
    }).success).toBe(false)
  })

  it('rejects arbitrary executable arguments', () => {
    expect(toolSchema.safeParse({
      name: 'browser.observe',
      args: {
        focus: 'Continue',
        javascript: 'document.body.click()',
      },
    }).success).toBe(false)
  })
})
