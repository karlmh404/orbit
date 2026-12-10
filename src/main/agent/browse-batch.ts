import type { Decision } from './protocol'
import type { ObservationRecord } from './context'

export type BrowseBatch = Extract<
  Decision, { kind: 'browse_batch' }
>

type Action = Extract<Decision, { kind: 'action' }>

export interface BrowseSnapshot {
  record: ObservationRecord
  url: string
  fingerprint: string
  remaining: number
}

interface BatchEnvironment {
  read(): BrowseSnapshot | undefined
  execute(action: Action): Promise<boolean | void>
}

export interface BatchResult {
  completed: number
  attempted: number
  reason: string
}

function normalize(value: string) {
  return value.normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function available(snapshot?: BrowseSnapshot):
  snapshot is BrowseSnapshot {
  return !!snapshot &&
    !snapshot.record.page.obstacle &&
    !snapshot.record.page.intervention
}

function safeDestination(
  current: string,
  destination?: string,
): string | undefined {
  if (!destination) return

  try {
    const source = new URL(current)
    const target = new URL(destination)

    if (
      !['http:', 'https:'].includes(target.protocol) ||
      source.origin !== target.origin ||
      target.username ||
      target.password ||
      target.href === source.href
    ) return

    if ([...target.searchParams.keys()].some(key =>
      /token|secret|password|credential|cookie|email|session|code/i.test(key)
    )) return

    return target.href
  } catch {
    return
  }
}

export async function runBrowseBatch(
  decision: BrowseBatch,
  environment: BatchEnvironment,
  signal: AbortSignal,
): Promise<BatchResult> {
  let completed = 0
  let attempted = 0

  const result = (reason: string): BatchResult => ({
    completed,
    attempted,
    reason,
  })

  signal.throwIfAborted()

  const initial = environment.read()

  if (
    !available(initial) ||
    initial.record.id !== decision.observation
  ) {
    return result('A fresh initial observation is required.')
  }

  if (
    decision.steps.length < 2 ||
    decision.steps.length > 5
  ) {
    return result('Invalid batch size.')
  }

  // Reserve two browser actions per step plus
  // one additional final verification action.
  if (
    initial.remaining <
    decision.steps.length * 2 + 1
  ) {
    return result('Insufficient browser action budget.')
  }

  const visited = new Set([initial.url])

  for (const step of decision.steps) {
    signal.throwIfAborted()

    const before = environment.read()

    if (!available(before)) {
      return result('The current page needs inspection.')
    }

    if (before.remaining < 3) {
      return result('The remaining action budget is too small.')
    }

    let action: Action
    let expectedURL = before.url

    if (step.operation === 'inspect') {
      action = {
        kind: 'action',
        tool: 'browser.observe',
        args: { focus: step.focus },
      }

    } else if (step.operation === 'follow') {
      const links = before.record.page.elements.filter(
        element =>
          element.interaction === 'link' &&
          !element.disabled &&
          normalize(element.label) === normalize(step.label)
      )

      // Never guess between duplicate controls.
      if (links.length !== 1) {
        return result('The requested link is missing or ambiguous.')
      }

      const destination = safeDestination(
        before.url,
        links[0].destination,
      )

      if (!destination || visited.has(destination)) {
        return result('The destination needs separate review.')
      }

      expectedURL = destination

      // Navigate only to the actual observed destination.
      // The registry still validates scope and URL safety.
      action = {
        kind: 'action',
        tool: 'browser.navigate',
        args: { url: destination },
      }

    } else {
      let ref: string | undefined

      if (step.anchor) {
        const anchors = before.record.page.elements.filter(
          element =>
            !element.disabled &&
            normalize(element.label) === normalize(step.anchor!) &&
            before.record.page.scrollRegions?.some(
              region => region.anchorRef === element.ref
            )
        )

        if (anchors.length !== 1) {
          return result('The scroll region is missing or ambiguous.')
        }

        ref = anchors[0].ref
      }

      action = {
        kind: 'action',
        tool: 'browser.scroll',
        args: ref
          ? { y: step.y, ref }
          : { y: step.y },
      }
    }

    attempted++

    // All operations use the existing action engine.
    // No direct access to browser internals.
    const success = await environment.execute(action)

    signal.throwIfAborted()

    if (success !== true) {
      return result('A browser operation failed.')
    }

    const after = environment.read()

    if (
      !available(after) ||
      after.record.id <= before.record.id
    ) {
      return result('No fresh unobstructed observation was obtained.')
    }

    if (after.url !== expectedURL) {
      return result('The browser reached an unexpected destination.')
    }

    if (
      step.operation === 'scroll' &&
      before.fingerprint === after.fingerprint
    ) {
      return result('Scrolling produced no observable progress.')
    }

    visited.add(after.url)
    completed++
  }

  return result('All browsing steps were verified.')
}
