import { describe, expect, it, vi } from 'vitest'

import {
  dispatchNativeClick,
  readClickPoint,
} from '../src/main/browser/native-click'

const point = { x: 120, y: 80 }

describe('Native click driver', () => {
  it('accepts a valid viewport coordinate', () => {
    expect(readClickPoint(point)).toEqual(point)
  })

  it('rejects invalid coordinates', () => {
    for (const value of [
      null,
      {},
      { x: -1, y: 10 },
      { x: Infinity, y: 10 },
      { x: 10, y: NaN },
      { x: '10', y: 10 },
    ]) {
      expect(() => readClickPoint(value)).toThrow()
    }
  })

  it('moves, revalidates, presses and releases in order', async () => {
    const events: string[] = []

    await dispatchNativeClick(
      point,
      async event => {
        events.push(event.type)
      },
      () => {},
      async () => {
        events.push('verify')
      },
      () => true,
    )

    expect(events).toEqual([
      'mouseMoved',
      'verify',
      'mousePressed',
      'mouseReleased',
    ])
  })

  it('never presses an invalidated target', async () => {
    const events: string[] = []

    await expect(dispatchNativeClick(
      point,
      async event => {
        events.push(event.type)
      },
      () => {},
      async () => {
        throw new Error('Target changed')
      },
      () => true,
    )).rejects.toThrow('Target changed')

    expect(events).toEqual(['mouseMoved'])
  })

  it('does not send input after cancellation before the gesture', async () => {
    const send = vi.fn(async () => {})

    await expect(dispatchNativeClick(
      point,
      send,
      () => {
        throw new Error('Cancelled')
      },
      async () => {},
      () => true,
    )).rejects.toThrow('Cancelled')

    expect(send).not.toHaveBeenCalled()
  })

  it('does not release into a different document', async () => {
    const events: string[] = []

    await expect(dispatchNativeClick(
      point,
      async event => {
        events.push(event.type)
      },
      () => {},
      async () => {},
      () => false,
    )).rejects.toThrow('outcome is uncertain')

    expect(events).toEqual([
      'mouseMoved',
      'mousePressed',
    ])
  })

  it('does not automatically repeat failed input', async () => {
    let calls = 0

    await expect(dispatchNativeClick(
      point,
      async event => {
        calls++

        if (event.type === 'mousePressed') {
          throw new Error('Chromium input failed')
        }
      },
      () => {},
      async () => {},
      () => true,
    )).rejects.toThrow('Chromium input failed')

    expect(calls).toBe(2)
  })
})
