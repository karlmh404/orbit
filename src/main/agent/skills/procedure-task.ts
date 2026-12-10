import {
  procedureOrigin,
  type ProceduralStore,
  type Procedure,
} from './procedural'

import {
  compileRecipe,
  recipeSchema,
  type Recipe,
} from './recipes'

import type {
  BrowseBatch,
  BatchResult,
} from '../browse-batch'

export interface ProcedureTask {
  mode: 'learn' | 'replay'
  origin: string
  recipe?: Recipe
}

interface ProcedureEnvironment {
  remaining(): number
  open(url: string): Promise<number | undefined>
  batch(batch: BrowseBatch): Promise<BatchResult | undefined>
  verify(): Promise<string | undefined>
}

type ProcedureResult =
  | {
    ok: true
    destination: string
    procedure?: Procedure
  }
  | {
    ok: false
    message: string
  }

export function isProcedureObjective(objective: string) {
  return /^\s*\[(learn|replay)-procedure\]/i.test(objective)
}

function validateLabel(label: string) {
  // Store only labels explicitly provided by the user.
  // Never learn passwords, email addresses or field values.
  if (
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’().,-]{0,119}$/u
      .test(label) ||
    /\b(password|logout|sign.?out|delete|purchase|checkout|payment|subscribe|supprimer|deconnexion)\b/i
      .test(label)
  ) {
    throw new Error('Use an ordinary public navigation label.')
  }

  return label
}

export function parseProcedureTask(
  objective: string,
): ProcedureTask | undefined {
  if (!isProcedureObjective(objective)) return

  const match = objective.trim().match(
    /^\[(learn|replay)-procedure\]\s+(.+)$/i
  )

  if (!match) {
    throw new Error('Invalid procedural task.')
  }

  const mode = match[1].toLowerCase() as
    ProcedureTask['mode']

  const parts = match[2]
    .split('|')
    .map(value => value.trim())

  if (
    parts.length > 3 ||
    parts.some(value => !value)
  ) {
    throw new Error('Invalid procedure parameters.')
  }

  const origin = procedureOrigin(parts[0])

  if (!origin) {
    throw new Error('Use a public HTTPS website root.')
  }

  const labels = parts.slice(1).map(validateLabel)

  if (!labels.length) {
    if (mode === 'learn') {
      throw new Error('Learning requires navigation labels.')
    }

    return { mode, origin }
  }

  const recipe = recipeSchema.parse(
    labels.length === 1
      ? {
        id: 'find-and-follow',
        label: labels[0],
      }
      : {
        id: 'navigate-sections',
        first: labels[0],
        second: labels[1],
      }
  )

  return { mode, origin, recipe }
}

export function isProcedureDestination(
  origin: string,
  address: string,
) {
  try {
    const target = new URL(address)

    if (
      target.protocol !== 'https:' ||
      target.origin !== origin ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    ) return false

    const path = decodeURIComponent(target.pathname)

    // Conservative restrictions for learned routes.
    // These are supplemental to the normal network
    // and browser permission checks.
    return !/(?:^|\/)(?:logout|signout|sign-out|delete|remove|checkout|payment|purchase|account|admin|unsubscribe|deconnexion)(?:\/|$)/i
      .test(path)

  } catch {
    return false
  }
}

function sameRecipe(first: Recipe, second: Recipe) {
  return JSON.stringify(first) === JSON.stringify(second)
}

export async function runProcedureTask(
  task: ProcedureTask,
  store: ProceduralStore,
  environment: ProcedureEnvironment,
  signal: AbortSignal,
): Promise<ProcedureResult> {
  const fail = (message: string): ProcedureResult => ({
    ok: false,
    message,
  })

  signal.throwIfAborted()

  let saved: Procedure | undefined
  let recipe = task.recipe

  if (task.mode === 'replay') {
    const candidates = store.candidates(task.origin)
      .filter(candidate =>
        !recipe || sameRecipe(candidate.recipe, recipe)
      )

    if (!candidates.length) {
      return fail(
        'No eligible saved procedure. Learn the route twice successfully first.'
      )
    }

    if (candidates.length !== 1) {
      return fail(
        'Several procedures match. Specify the exact navigation labels.'
      )
    }

    saved = candidates[0]
    recipe = saved.recipe
  }

  if (!recipe || recipe.id === 'scan-list') {
    return fail('No eligible navigation recipe.')
  }

  const compiled = compileRecipe({
    kind: 'skill_recipe',
    version: 1,
    observation: 1,
    recipe,
  })

  // Initial navigation and observation, up to two
  // actions per recipe step, plus final verification.
  if (
    environment.remaining() <
    compiled.steps.length * 2 + 3
  ) {
    return fail('Insufficient action budget.')
  }

  const observation = await environment.open(
    task.origin + '/'
  )

  signal.throwIfAborted()

  if (!observation) {
    return fail(
      'Could not verify the starting page. Nothing was learned.'
    )
  }

  compiled.observation = observation

  const result = await environment.batch(compiled)

  signal.throwIfAborted()

  if (
    !result ||
    result.completed !== compiled.steps.length ||
    result.attempted !== compiled.steps.length
  ) {
    // Invalidate a known recipe when there is specific
    // evidence that its navigation assumptions changed.
    // Cancellation and unrelated network failures are
    // not treated as proof that the recipe is obsolete.
    if (
      saved &&
      result &&
      [
        'The requested link is missing or ambiguous.',
        'The destination needs separate review.',
        'The browser reached an unexpected destination.',
      ].includes(result.reason)
    ) {
      store.recordFailure(saved.id)
    }

    return fail(
      'Procedure stopped: ' +
      (result?.reason ?? 'No verified execution result.')
    )
  }

  const destination = await environment.verify()

  signal.throwIfAborted()

  if (!destination) {
    return fail(
      'Final page verification failed. Nothing was learned.'
    )
  }

  if (!isProcedureDestination(task.origin, destination)) {
    if (saved) store.recordFailure(saved.id)

    return fail('The final destination is outside the approved route.')
  }

  // The explicit native task is the user's approval.
  // No AI-generated decision can invoke this storage path.
  const procedure = store.recordVerified({
    origin: task.origin,
    recipe,
    approved: true,
    completed: result.completed,
    attempted: result.attempted,
  })

  return {
    ok: true,
    destination,
    procedure,
  }
}
