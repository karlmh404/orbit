import { setTimeout as delay } from 'node:timers/promises'
import { clean } from '../agent/redact'
import type { AccessibilitySummary } from '../../shared/browser'

interface AXNode {
  ignored?: boolean
  role?: { value?: unknown }
  name?: { value?: unknown }
  properties?: {
    name: string
    value?: { value?: unknown }
  }[]
}

const landmarkRoles = new Set([
  'main', 'navigation', 'banner', 'contentinfo',
  'complementary', 'search', 'form', 'dialog',
  'alertdialog', 'region',
])

const controlRoles = new Set([
  'button', 'link', 'tab', 'menuitem', 'combobox',
  'textbox', 'checkbox', 'radio', 'switch',
  'listbox', 'option',
])

function normalize(text: string) {
  return text.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function summarizeAccessibility(
  input: unknown,
  focus = '',
): AccessibilitySummary {
  const nodes = Array.isArray(input)
    ? input as AXNode[]
    : []

  const landmarks = new Set<string>()
  const headings = new Set<string>()
  const controls = new Map<string, number>()

  const matches: AccessibilitySummary['matches'] = []
  const seen = new Set<string>()

  const phrase = normalize(focus.slice(0, 160))
  const terms = phrase.split(/\s+/)
    .filter(term => term.length > 1)
    .slice(0, 8)

  const ranked: {
    role: string
    label: string
    score: number
  }[] = []

  for (const node of nodes.slice(0, 1500)) {
    if (!node || node.ignored !== false) continue

    if (node.properties?.some(property =>
      property.name === 'hidden' &&
      property.value?.value === true
    )) continue

    const role = node.role?.value

    if (typeof role !== 'string') continue

    if (landmarkRoles.has(role)) {
      landmarks.add(role)
    }

    if (controlRoles.has(role)) {
      controls.set(
        role,
        (controls.get(role) ?? 0) + 1,
      )
    }

    // Never consume AX values, descriptions,
    // backend node IDs or private input contents.

    const name = node.name?.value

    if (typeof name !== 'string') continue

    if (role === 'heading' && headings.size < 6) {
      const heading = clean(name, 100)
      if (heading) headings.add(heading)
    }

    // Only accessible button/link-like names become
    // matching hints. They are NOT action references.

    if (!phrase ||
        !['button', 'link', 'tab', 'menuitem'].includes(role)) {
      continue
    }

    const label = clean(name, 100)
    const normalized = normalize(label)

    if (!normalized) continue

    const score =
      normalized === phrase ? 100 :
      normalized.includes(phrase) ? 70 :
      terms.reduce(
        (total, term) =>
          total + (
            normalized.split(' ').includes(term)
              ? 10 : 0
          ),
        0,
      )

    if (!score) continue

    const key = `${role}:${normalized}`

    if (seen.has(key)) continue
    seen.add(key)

    ranked.push({ role, label, score })
  }

  ranked.sort((a, b) => b.score - a.score)

  for (const item of ranked.slice(0, 4)) {
    matches.push({
      role: item.role,
      label: item.label,
    })
  }

  return {
    landmarks: [...landmarks].slice(0, 8),
    headings: [...headings],
    controls: Object.fromEntries(controls),
    matches,
    depthLimited: true,
    scanLimited: nodes.length > 1500,
  }
}

export async function readAccessibility(
  send: () => Promise<unknown>,
  focus: string,
  signal: AbortSignal,
  deadline: number,
): Promise<AccessibilitySummary | undefined> {
  signal.throwIfAborted()

  const budget = Math.min(
    800,
    deadline - Date.now() - 150,
  )

  if (budget < 50) return undefined

  const timeout = new AbortController()

  try {
    const reply = await Promise.race([
      send(),
      delay(budget, undefined, {
        signal: AbortSignal.any([signal, timeout.signal]),
      }),
    ])

    signal.throwIfAborted()

    if (!reply || typeof reply !== 'object') {
      return undefined
    }

    const nodes = (reply as { nodes?: unknown }).nodes

    if (!Array.isArray(nodes)) return undefined

    return summarizeAccessibility(nodes, focus)
  } catch {
    signal.throwIfAborted()

    // AX is optional. Ordinary DOM observation
    // remains functional when Chromium rejects it.
    return undefined
  } finally {
    timeout.abort()
  }
}
