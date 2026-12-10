import { BrowserFault } from './errors'

export interface ClickPoint {
  x: number
  y: number
}

interface MouseCommand extends ClickPoint {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased'
  button?: 'left'
  buttons?: number
  clickCount?: number
}

export function readClickPoint(value: unknown): ClickPoint {
  if (!value || typeof value !== 'object') {
    throw new BrowserFault(
      'not_interactive',
      'The page did not return a valid click position.',
    )
  }

  const point = value as Partial<ClickPoint>

  if (
    typeof point.x !== 'number' ||
    typeof point.y !== 'number' ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    point.x < 0 ||
    point.y < 0
  ) {
    throw new BrowserFault(
      'not_interactive',
      'The click position is invalid.',
    )
  }

  return { x: point.x, y: point.y }
}

export async function dispatchNativeClick(
  point: ClickPoint,
  send: (event: MouseCommand) => Promise<unknown>,
  assertReady: () => void,
  verify: () => Promise<void>,
  canRelease: () => boolean,
) {
  assertReady()

  await send({
    ...point,
    type: 'mouseMoved',
    buttons: 0,
  })

  // Hover can reveal a menu or replace the target.
  // Never press until the isolated world checks again.
  assertReady()
  await verify()
  assertReady()

  await send({
    ...point,
    type: 'mousePressed',
    button: 'left',
    buttons: 1,
    clickCount: 1,
  })

  // Complete an already-started gesture only in the
  // same visible document. Never replay a click.
  if (!canRelease()) {
    throw new BrowserFault(
      'page_unavailable',
      'The document changed during the click. Its outcome is uncertain.',
    )
  }

  await send({
    ...point,
    type: 'mouseReleased',
    button: 'left',
    buttons: 0,
    clickCount: 1,
  })
}
