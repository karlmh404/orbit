import { describe, expect, it } from 'vitest'
import { browserArguments } from '../src/main/browser/schemas'

const schema = browserArguments['browser.scroll']

const ref =
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1:' +
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:2'

describe('Nested scrolling arguments', () => {
  it('preserves ordinary document scrolling', () => {
    expect(schema.safeParse({
      y: 300,
    }).success).toBe(true)
  })

  it('accepts a current element reference', () => {
    expect(schema.safeParse({
      ref,
      y: 300,
    }).success).toBe(true)
  })

  it('supports negative scroll distances', () => {
    expect(schema.safeParse({
      ref,
      y: -300,
    }).success).toBe(true)
  })

  it('rejects invalid references', () => {
    expect(schema.safeParse({
      ref: '#arbitrary-selector',
      y: 300,
    }).success).toBe(false)
  })

  it('rejects excessive scroll distances', () => {
    expect(schema.safeParse({
      ref,
      y: 4001,
    }).success).toBe(false)
  })

  it('rejects arbitrary executable arguments', () => {
    expect(schema.safeParse({
      y: 100,
      javascript: 'window.scrollTo(0, 500)',
    }).success).toBe(false)
  })
})
