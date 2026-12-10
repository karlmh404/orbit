import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

import {
  recipeSchema,
  compileRecipe,
  type Recipe,
} from './recipes'

export const PROCEDURE_VERSION = 1

export const MAX_PROCEDURES = 200
export const MAX_CANDIDATES = 3

export const PROCEDURE_TTL =
  30 * 24 * 60 * 60 * 1000

export interface Procedure {
  id: string
  origin: string
  recipe: Recipe
  version: number
  successes: number
  failures: number
  confidence: number
  lastVerified: number
  updatedAt: number
  enabled: boolean
}

interface ProcedureRow {
  id: string
  origin: string
  recipe: string
  version: number
  successes: number
  failures: number
  last_verified: number
  updated_at: number
  enabled: number
}

interface VerifiedProcedure {
  origin: string
  recipe: unknown
  approved: boolean
  completed: number
  attempted: number
}

export function procedureOrigin(
  value: string,
): string | undefined {
  try {
    const url = new URL(value)

    // V1 learns procedures starting at a website root.
    // Avoid retaining paths, queries and fragments.
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.port
    ) return

    const host = url.hostname
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '')

    if (
      isIP(host) ||
      !host.includes('.') ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.endsWith('.test')
    ) return

    return url.origin
  } catch {
    return
  }
}

function procedureId(
  origin: string,
  recipe: Recipe,
) {
  return createHash('sha256')
    .update(JSON.stringify([
      PROCEDURE_VERSION,
      origin,
      recipe,
    ]))
    .digest('hex')
}

function decode(
  row: ProcedureRow,
): Procedure | undefined {
  try {
    if (row.version !== PROCEDURE_VERSION) return

    if (procedureOrigin(row.origin) !== row.origin) {
      return
    }

    const parsed = recipeSchema.safeParse(
      JSON.parse(row.recipe)
    )

    if (!parsed.success) return

    if (
      procedureId(row.origin, parsed.data) !== row.id
    ) return

    return {
      id: row.id,
      origin: row.origin,
      recipe: parsed.data,
      version: row.version,
      successes: row.successes,
      failures: row.failures,

      // Smoothed reliability score.
      // Avoid treating one success as certainty.
      confidence:
        (row.successes + 1) /
        (row.successes + row.failures + 2),

      lastVerified: row.last_verified,
      updatedAt: row.updated_at,
      enabled: row.enabled === 1,
    }
  } catch {
    return
  }
}

export function createProceduralStore(
  filename: string,
  clock: () => number = Date.now,
) {
  const db = new DatabaseSync(filename)

  db.exec(`
    PRAGMA busy_timeout = 1000;

    CREATE TABLE IF NOT EXISTS procedures (
      id TEXT PRIMARY KEY,
      origin TEXT NOT NULL,
      recipe TEXT NOT NULL,
      version INTEGER NOT NULL,
      successes INTEGER NOT NULL
        CHECK (successes >= 1),
      failures INTEGER NOT NULL DEFAULT 0
        CHECK (failures >= 0),
      last_verified INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
        CHECK (enabled IN (0, 1))
    ) STRICT;

    CREATE INDEX IF NOT EXISTS procedures_origin
      ON procedures(origin, enabled);
  `)

  const byId = db.prepare(`
    SELECT * FROM procedures WHERE id = ?
  `)

  const count = db.prepare(`
    SELECT COUNT(*) AS total FROM procedures
  `)

  const save = db.prepare(`
    INSERT INTO procedures (
      id, origin, recipe, version,
      successes, failures,
      last_verified, updated_at, enabled
    )
    VALUES (?, ?, ?, ?, 1, 0, ?, ?, 1)

    ON CONFLICT(id) DO UPDATE SET
      successes = MIN(successes + 1, 1000000),
      last_verified = excluded.last_verified,
      updated_at = excluded.updated_at,
      enabled = 1
  `)

  const fail = db.prepare(`
    UPDATE procedures SET
      failures = MIN(failures + 1, 1000000),
      enabled = 0,
      updated_at = ?
    WHERE id = ?
  `)

  const remove = db.prepare(`
    DELETE FROM procedures WHERE id = ?
  `)

  const query = db.prepare(`
    SELECT * FROM procedures
    WHERE origin = ?
      AND version = ?
      AND enabled = 1
      AND successes >= 2
      AND last_verified >= ?
      AND last_verified <= ?
    ORDER BY
      (successes + 1.0) /
        (successes + failures + 2.0) DESC,
      last_verified DESC,
      id ASC
    LIMIT ?
  `)

  function get(id: string) {
    const row = byId.get(id) as unknown as
      ProcedureRow | undefined

    return row ? decode(row) : undefined
  }

  function recordVerified(
    input: VerifiedProcedure,
  ): Procedure | undefined {
    // Approval must be supplied by trusted application
    // code, never by model-generated instructions.
    if (input.approved !== true) return

    const origin = procedureOrigin(input.origin)

    if (!origin) return

    const parsed = recipeSchema.safeParse(input.recipe)

    if (!parsed.success) return

    // Scrolling can depend heavily on transient content.
    // Learn navigation recipes only in V1.
    if (parsed.data.id === 'scan-list') return

    const recipe = parsed.data

    const expected = compileRecipe({
      kind: 'skill_recipe',
      version: PROCEDURE_VERSION,
      observation: 1,
      recipe,
    }).steps.length

    // Partial executions are not successful procedures.
    if (
      input.completed !== expected ||
      input.attempted !== expected
    ) return

    const id = procedureId(origin, recipe)

    const now = Math.floor(clock())

    db.exec('BEGIN IMMEDIATE')

    try {
      const exists = byId.get(id)

      if (!exists) {
        const total = Number(count.get()?.total ?? 0)

        // Never silently evict previously saved recipes.
        if (total >= MAX_PROCEDURES) {
          db.exec('ROLLBACK')
          return
        }
      }

      save.run(
        id,
        origin,
        JSON.stringify(recipe),
        PROCEDURE_VERSION,
        now,
        now,
      )

      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }

    return get(id)
  }

  function candidates(originValue: string) {
    const origin = procedureOrigin(originValue)

    if (!origin) return []

    const now = Math.floor(clock())

    const rows = query.all(
      origin,
      PROCEDURE_VERSION,
      now - PROCEDURE_TTL,
      now,
      MAX_CANDIDATES,
    ) as unknown as ProcedureRow[]

    return rows
      .map(decode)
      .filter(
        (item): item is Procedure =>
          !!item && item.confidence >= 0.6
      )
  }

  function list() {
    const rows = db.prepare(`
      SELECT * FROM procedures
      ORDER BY updated_at DESC, id ASC
      LIMIT ?
    `).all(MAX_PROCEDURES) as unknown as ProcedureRow[]

    return rows
      .map(decode)
      .filter(
        (item): item is Procedure => !!item
      )
  }

  function recordFailure(id: string) {
    fail.run(Math.floor(clock()), id)

    return get(id)
  }

  return {
    get,
    list,
    candidates,
    recordVerified,
    recordFailure,

    remove(id: string) {
      return Number(remove.run(id).changes) > 0
    },

    clear() {
      db.exec('DELETE FROM procedures')
    },

    close() {
      db.close()
    },
  }
}

export type ProceduralStore =
  ReturnType<typeof createProceduralStore>
