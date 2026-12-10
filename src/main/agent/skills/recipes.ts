import { z } from 'zod'
import type { BrowseBatch } from '../browse-batch'

const label = z.string().trim().min(1).max(120)
const focus = z.string().trim().min(1).max(160)

export const recipeSchema = z.discriminatedUnion('id', [
  z.strictObject({
    id: z.literal('find-and-follow'),
    label,
  }),

  z.strictObject({
    id: z.literal('navigate-sections'),
    first: label,
    second: label,
    focus: focus.optional(),
  }),

  z.strictObject({
    id: z.literal('scan-list'),
    focus,
    anchor: label.optional(),
    y: z.number().int()
      .min(-1500)
      .max(1500)
      .refine(value => value !== 0),
  }),
])

export const recipeDecisionSchema = z.strictObject({
  kind: z.literal('skill_recipe'),
  version: z.literal(1),
  observation: z.number().int().min(1),
  recipe: recipeSchema,
})

export type Recipe = z.infer<typeof recipeSchema>

export type RecipeDecision =
  z.infer<typeof recipeDecisionSchema>

export const executableRecipes = [
  {
    id: 'find-and-follow',
    version: 1,
    title: 'Find and follow a link',
    skill: 'website-navigation',
  },
  {
    id: 'navigate-sections',
    version: 1,
    title: 'Navigate website sections',
    skill: 'website-navigation',
  },
  {
    id: 'scan-list',
    version: 1,
    title: 'Explore a scrolling list',
    skill: 'data-extraction',
  },
] as const

export function compileRecipe(
  decision: RecipeDecision,
): BrowseBatch {
  const validated = recipeDecisionSchema.parse(decision)
  const recipe = validated.recipe

  const steps: BrowseBatch['steps'] = []

  switch (recipe.id) {
    case 'find-and-follow':
      steps.push(
        {
          operation: 'inspect',
          focus: recipe.label,
        },
        {
          operation: 'follow',
          label: recipe.label,
        },
      )
      break

    case 'navigate-sections':
      steps.push(
        {
          operation: 'inspect',
          focus: recipe.first,
        },
        {
          operation: 'follow',
          label: recipe.first,
        },
        {
          operation: 'inspect',
          focus: recipe.second,
        },
        {
          operation: 'follow',
          label: recipe.second,
        },
      )

      if (recipe.focus) {
        steps.push({
          operation: 'inspect',
          focus: recipe.focus,
        })
      }

      break

    case 'scan-list':
      if (recipe.anchor) {
        steps.push({
          operation: 'inspect',
          focus: recipe.anchor,
        })
      }

      steps.push(
        {
          operation: 'scroll',
          y: recipe.y,
          ...(recipe.anchor
            ? { anchor: recipe.anchor }
            : {}),
        },
        {
          operation: 'inspect',
          focus: recipe.focus,
        },
      )

      break
  }

  return {
    kind: 'browse_batch',
    observation: validated.observation,
    steps,
  }
}

export function renderRecipeContext(): string {
  return [
    'EXECUTABLE_SKILLS v1',
    'For predictable public browsing, prefer a reusable recipe.',
    'Return {"kind":"skill_recipe","version":1,"observation":1,"recipe":{...}} using the latest observation ID.',
    'Available recipe objects:',
    '{"id":"find-and-follow","label":"Careers"}',
    '{"id":"navigate-sections","first":"Careers","second":"Internships","focus":"Software"}',
    '{"id":"scan-list","focus":"Opportunity","y":500,"anchor":"Results"}',
    'focus is optional for navigate-sections; anchor is optional for scan-list.',
    'Use exact expected labels. All recipes retain browse_batch restrictions and stop on uncertainty.',
    'Recipes do not authorize submissions or override the objective.',
  ].join('\n')
}
