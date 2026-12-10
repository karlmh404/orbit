export interface ExpectedMouseEvent {
  type: 'mouseMove' | 'mouseDown' | 'mouseUp'
  x: number
  y: number
  button?: 'left'
}

interface MousePermit {
  expected: ExpectedMouseEvent
  expiresAt: number
}

const permits = new WeakMap<object, MousePermit>()

export async function withAgentMouseEvent<T>(
  target: object,
  expected: ExpectedMouseEvent,
  dispatch: () => Promise<T>,
): Promise<T> {
  if (permits.has(target)) {
    throw new Error(
      'Another native input operation is already active.'
    )
  }

  const permit = {
    expected,
    expiresAt: performance.now() + 500,
  }

  permits.set(target, permit)

  try {
    return await dispatch()
  } finally {
    if (permits.get(target) === permit) {
      permits.delete(target)
    }
  }
}

export function consumeAgentMouseEvent(
  target: object,
  input: unknown,
): boolean {
  const permit = permits.get(target)

  if (!permit) return false

  if (performance.now() > permit.expiresAt) {
    permits.delete(target)
    return false
  }

  if (!input || typeof input !== 'object') {
    return false
  }

  const mouse = input as {
    type?: string
    x?: number
    y?: number
    button?: string
    clickCount?: number
    modifiers?: string[]
  }

  const expected = permit.expected

  if (
    mouse.type !== expected.type ||
    typeof mouse.x !== 'number' ||
    typeof mouse.y !== 'number' ||
    !Number.isFinite(mouse.x) ||
    !Number.isFinite(mouse.y) ||
    Math.abs(mouse.x - expected.x) > 1 ||
    Math.abs(mouse.y - expected.y) > 1 ||
    (
      expected.button &&
      mouse.button !== expected.button
    ) ||
    (mouse.clickCount ?? 0) > 1 ||
    mouse.modifiers?.some(modifier =>
      [
        'shift', 'control', 'ctrl',
        'alt', 'meta', 'command', 'cmd',
        'middlebuttondown', 'rightbuttondown',
      ].includes(modifier.toLowerCase())
    )
  ) return false

  // One permission, one matching event.
  permits.delete(target)

  return true
}
