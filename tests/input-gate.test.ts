import { describe, expect, it } from 'vitest'

import {
  withAgentMouseEvent,
  consumeAgentMouseEvent,
} from '../src/main/browser/input-gate'

const press = {
  type: 'mouseDown',
  x: 120,
  y: 80,
  button: 'left',
} as const

describe('Scoped agent mouse permissions', () => {
  it('blocks input without a permit', () => {
    expect(
      consumeAgentMouseEvent({}, press)
    ).toBe(false)
  })

  it('permits one matching event only', async () => {
    const target = {}

    await withAgentMouseEvent(
      target,
      press,
      async () => {
        expect(
          consumeAgentMouseEvent(target, press)
        ).toBe(true)

        expect(
          consumeAgentMouseEvent(target, press)
        ).toBe(false)
      },
    )
  })

  it('isolates permits by browser contents', async () => {
    const target = {}
    const unrelated = {}

    await withAgentMouseEvent(
      target,
      press,
      async () => {
        expect(
          consumeAgentMouseEvent(unrelated, press)
        ).toBe(false)

        expect(
          consumeAgentMouseEvent(target, press)
        ).toBe(true)
      },
    )
  })

  it('rejects incorrect coordinates', async () => {
    const target = {}

    await withAgentMouseEvent(
      target,
      press,
      async () => {
        expect(consumeAgentMouseEvent(target, {
          ...press,
          x: 300,
        })).toBe(false)

        expect(
          consumeAgentMouseEvent(target, press)
        ).toBe(true)
      },
    )
  })

  it('rejects a different mouse event', async () => {
    const target = {}

    await withAgentMouseEvent(
      target,
      press,
      async () => {
        expect(consumeAgentMouseEvent(target, {
          ...press,
          type: 'mouseUp',
        })).toBe(false)
      },
    )
  })

  it('rejects unexpected buttons and modifiers', async () => {
    const target = {}

    await withAgentMouseEvent(
      target,
      press,
      async () => {
        expect(consumeAgentMouseEvent(target, {
          ...press,
          button: 'right',
        })).toBe(false)

        expect(consumeAgentMouseEvent(target, {
          ...press,
          modifiers: ['control'],
        })).toBe(false)
      },
    )
  })

  it('removes unused permits after dispatch', async () => {
    const target = {}

    await withAgentMouseEvent(
      target, press, async () => {},
    )

    expect(
      consumeAgentMouseEvent(target, press)
    ).toBe(false)
  })

  it('cleans up after dispatch failure', async () => {
    const target = {}

    await expect(withAgentMouseEvent(
      target,
      press,
      async () => {
        throw new Error('Dispatch failed')
      },
    )).rejects.toThrow('Dispatch failed')

    expect(
      consumeAgentMouseEvent(target, press)
    ).toBe(false)
  })

  it('rejects concurrent permits on one tab', async () => {
    const target = {}

    await withAgentMouseEvent(
      target,
      press,
      async () => {
        await expect(withAgentMouseEvent(
          target,
          press,
          async () => {},
        )).rejects.toThrow('already active')
      },
    )
  })
})
