import { recipeDecisionSchema } from './skills/recipes'
import { z } from 'zod'
import { defaultBudgets } from '../../shared/agent'

const text = (max: number) => z.string().trim().min(1).max(max)

export const startSchema = z.strictObject({
  objective: text(8000),
  model: text(200),
  budgets: z.strictObject({
    actions: z.number().int().min(1).max(100),
    minutes: z.number().int().min(1).max(30),
    recoveries: z.number().int().min(0).max(5),
  }).default(defaultBudgets),
  allowedHosts: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9.-]{0,252}$/)).max(12).default([]),
})
export type StartInput = z.output<typeof startSchema>

export const commandSchema = z.discriminatedUnion('action', [
  z.strictObject({ id: z.uuid(), action: z.enum(['pause', 'resume', 'stop']) }),
  z.strictObject({ id: z.uuid(), action: z.enum(['approve', 'deny']), approvalId: z.uuid() }),
])

const batchReviewSchema = z.strictObject({
  observation: z.number().int().min(1),
  relevance: z.enum(['relevant', 'irrelevant']),
  findings: z.array(z.strictObject({
    criterion: z.number().int().min(1).max(5),
    excerpt: text(440),
  })).max(4),
})

const workflowRef = z.string().max(110)
  .regex(/^[a-f0-9-]+:\d+:[a-f0-9-]+:\d+$/)

const workflowStep = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('type'),
    ref: workflowRef,
    text: z.string().min(1).max(300),
  }),
  z.strictObject({
    operation: z.literal('select'),
    ref: workflowRef,
    label: z.string().min(1).max(240),
  }),
])

const browseStep = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('inspect'),
    focus: z.string().trim().min(1).max(160),
  }),
  z.strictObject({
    operation: z.literal('follow'),
    label: z.string().trim().min(1).max(120),
  }),
  z.strictObject({
    operation: z.literal('scroll'),
    y: z.number().int().min(-1500).max(1500)
      .refine(value => value !== 0),
    anchor: z.string().trim().min(1).max(120).optional(),
  }),
])

export const decisionSchema = z.discriminatedUnion('kind', [
  recipeDecisionSchema,
  z.strictObject({
    kind: z.literal('browse_batch'),
    observation: z.number().int().min(1),
    steps: z.array(browseStep).min(2).max(5),
  }),
  z.strictObject({
    kind: z.literal('workflow'),
    observation: z.number().int().min(1),
    steps: z.array(workflowStep).min(2).max(5),
  }),
  z.strictObject({ kind: z.literal('plan'), research: z.boolean().optional(), steps: z.array(text(180)).min(1).max(8), criteria: z.array(text(180)).min(1).max(5) }),
  z.strictObject({ kind: z.literal('replan'), steps: z.array(text(180)).min(1).max(8) }),
  z.strictObject({ kind: z.literal('action'), tool: text(80), args: z.record(z.string(), z.unknown()) }),
  z.strictObject({ kind: z.literal('sources'), urls: z.array(text(2048)).min(1).max(3) }),
  z.strictObject({
    kind: z.literal('reviews'),
    reviews: z.array(batchReviewSchema).min(1).max(3),
  }),
  z.strictObject({
    kind: z.literal('search_ranked'),
    query: z.string().trim().min(1).max(300),
  }),
  z.strictObject({
    kind: z.literal('ranked_sources'),
  }),
  z.strictObject({
    kind: z.literal('application_draft'),
    letter: z.string().trim().min(20).max(4000),
    strengths: z.array(
      z.string().trim().min(1).max(300)
    ).max(6),
    unknowns: z.array(
      z.string().trim().min(1).max(300)
    ).max(8),
  }),
  z.strictObject({ kind: z.literal('review'), observation: z.number().int().min(1),
    relevance: z.enum(['relevant', 'irrelevant']), findings: z.array(z.strictObject({
      criterion: z.number().int().min(1).max(5), excerpt: text(440),
    })).max(4) }),
  z.strictObject({ kind: z.literal('complete'), evidence: z.array(z.strictObject({
    criterion: z.number().int().min(1).max(5), observation: z.number().int().min(1), excerpt: text(440),
  })).min(1).max(5) }),
  z.strictObject({ kind: z.literal('pause'), reason: z.enum(['authentication', 'captcha', 'missing_information', 'website_restriction']) }),
  z.strictObject({ kind: z.literal('fail'), reason: z.enum(['unavailable', 'insufficient_evidence', 'out_of_scope']) }),
])
export type Decision = z.infer<typeof decisionSchema>

export function parseDecision(raw: string): Decision | undefined {
  if (raw.length > 12_000) return

  let normalized = raw.trim()
  if (!normalized) return

  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(normalized)
  if (fence) normalized = fence[1].trim()

  if (normalized.length > 12_000) return

  // Do not extract arbitrary JSON from prose: it may hide a second decision.
  if (!normalized.startsWith('{') || !normalized.endsWith('}')) return

  try {
    const result = decisionSchema.safeParse(JSON.parse(normalized))
    if (result.success) return result.data
  } catch { /* Invalid JSON is a recoverable model response. */ }
}
