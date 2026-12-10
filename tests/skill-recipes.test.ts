import { describe, expect, it, vi } from 'vitest'

import { parseDecision } from '../src/main/agent/protocol'

import {
  compileRecipe,
  executableRecipes,
  recipeDecisionSchema,
  renderRecipeContext,
} from '../src/main/agent/skills/recipes'

import type {
  RecipeDecision,
} from '../src/main/agent/skills/recipes'

import {
  runBrowseBatch,
  type BrowseSnapshot,
} from '../src/main/agent/browse-batch'

function invocation(
  recipe: RecipeDecision['recipe'],
): RecipeDecision {
  return {
    kind: 'skill_recipe',
    version: 1,
    observation: 1,
    recipe,
  }
}

describe('Executable skill recipes', () => {
  it('registers unique versioned recipes', () => {
    expect(executableRecipes).toHaveLength(3)

    expect(new Set(
      executableRecipes.map(item => item.id)
    ).size).toBe(3)
  })

  it('compiles link discovery', () => {
    const compiled = compileRecipe(invocation({
      id: 'find-and-follow',
      label: 'Careers',
    }))

    expect(compiled).toEqual({
      kind: 'browse_batch',
      observation: 1,
      steps: [
        {
          operation: 'inspect',
          focus: 'Careers',
        },
        {
          operation: 'follow',
          label: 'Careers',
        },
      ],
    })
  })

  it('compiles a two-section workflow', () => {
    const compiled = compileRecipe(invocation({
      id: 'navigate-sections',
      first: 'Careers',
      second: 'Internships',
      focus: 'Python',
    }))

    expect(compiled.steps).toEqual([
      { operation: 'inspect', focus: 'Careers' },
      { operation: 'follow', label: 'Careers' },
      { operation: 'inspect', focus: 'Internships' },
      { operation: 'follow', label: 'Internships' },
      { operation: 'inspect', focus: 'Python' },
    ])
  })

  it('supports document scrolling', () => {
    const compiled = compileRecipe(invocation({
      id: 'scan-list',
      focus: 'Machine learning',
      y: 500,
    }))

    expect(compiled.steps).toEqual([
      { operation: 'scroll', y: 500 },
      {
        operation: 'inspect',
        focus: 'Machine learning',
      },
    ])
  })

  it('supports an observed nested scroll anchor', () => {
    const compiled = compileRecipe(invocation({
      id: 'scan-list',
      focus: 'Internship',
      anchor: 'Results',
      y: 500,
    }))

    expect(compiled.steps).toEqual([
      {
        operation: 'inspect',
        focus: 'Results',
      },
      {
        operation: 'scroll',
        anchor: 'Results',
        y: 500,
      },
      {
        operation: 'inspect',
        focus: 'Internship',
      },
    ])
  })

  it('registers recipes in the agent protocol', () => {
    const input = invocation({
      id: 'find-and-follow',
      label: 'Jobs',
    })

    expect(
      parseDecision(JSON.stringify(input))
    ).toEqual(input)
  })

  it('rejects unknown recipes', () => {
    expect(recipeDecisionSchema.safeParse({
      kind: 'skill_recipe',
      version: 1,
      observation: 1,
      recipe: {
        id: 'submit-application',
      },
    }).success).toBe(false)
  })

  it('rejects unsupported recipe versions', () => {
    expect(recipeDecisionSchema.safeParse({
      ...invocation({
        id: 'find-and-follow',
        label: 'Jobs',
      }),
      version: 99,
    }).success).toBe(false)
  })

  it('rejects arbitrary executable arguments', () => {
    expect(recipeDecisionSchema.safeParse({
      ...invocation({
        id: 'find-and-follow',
        label: 'Jobs',
      }),
      javascript: 'document.forms[0].submit()',
    }).success).toBe(false)
  })

  it('rejects excessive scroll distances', () => {
    expect(recipeDecisionSchema.safeParse(
      invocation({
        id: 'scan-list',
        focus: 'Jobs',
        y: 1501,
      }),
    ).success).toBe(false)
  })

  it('rejects zero-distance scrolling', () => {
    expect(recipeDecisionSchema.safeParse(
      invocation({
        id: 'scan-list',
        focus: 'Jobs',
        y: 0,
      }),
    ).success).toBe(false)
  })

  it('keeps recipe guidance compact', () => {
    expect(renderRecipeContext().length)
      .toBeLessThan(1200)
  })

  it('runs a recipe through the existing batch runner', async () => {
    const home = 'https://example.com/'
    const careers = home + 'careers'

    let current: BrowseSnapshot = {
      url: home,
      remaining: 20,
      fingerprint: home,
      record: {
        id: 1,
        version: 1,
        page: {
          url: home,
          title: 'Home',
          text: 'Company homepage',
          elements: [],
          truncated: false,
        },
      },
    }

    const execute = vi.fn(async () => {
      if (current.record.id === 1) {
        current = {
          ...current,
          remaining: 19,
          record: {
            ...current.record,
            id: 2,
            page: {
              ...current.record.page,
              elements: [{
                ref:
                  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1:' +
                  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:1',
                label: 'Careers',
                role: 'link',
                interaction: 'link',
                destination: careers,
                disabled: false,
              }],
            },
          },
        }
      } else {
        current = {
          url: careers,
          remaining: 17,
          fingerprint: careers,
          record: {
            id: 3,
            version: 2,
            page: {
              url: careers,
              title: 'Careers',
              text: 'Current opportunities',
              elements: [],
              truncated: false,
            },
          },
        }
      }

      return true
    })

    const batch = compileRecipe(invocation({
      id: 'find-and-follow',
      label: 'Careers',
    }))

    const result = await runBrowseBatch(
      batch,
      {
        read: () => current,
        execute,
      },
      new AbortController().signal,
    )

    expect(result.completed).toBe(2)

    expect(execute).toHaveBeenNthCalledWith(1, {
      kind: 'action',
      tool: 'browser.observe',
      args: { focus: 'Careers' },
    })

    expect(execute).toHaveBeenNthCalledWith(2, {
      kind: 'action',
      tool: 'browser.navigate',
      args: { url: careers },
    })
  })
})
