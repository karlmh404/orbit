import { describe, expect, it } from 'vitest'

import {
  builtInSkills,
  selectSkills,
  renderSkillContext,
  normalizeSkillText,
  MAX_ACTIVE_SKILLS,
  MAX_SKILL_CONTEXT,
} from '../src/main/agent/skills'

const ids = (
  objective: string,
  research = false,
) => selectSkills({
  objective,
  research,
}).map(item => item.skill.id)

describe('Orbit Skills Engine', () => {
  it('has six built-in skills with unique identifiers', () => {
    expect(builtInSkills).toHaveLength(6)

    expect(new Set(
      builtInSkills.map(skill => skill.id)
    ).size).toBe(6)
  })

  it('recognizes internship discovery', () => {
    expect(ids(
      'Find AI internships in Paris'
    )).toContain('job-discovery')
  })

  it('recognizes French objectives', () => {
    expect(ids(
      'Trouver des offres de stage en intelligence artificielle'
    )).toContain('job-discovery')
  })

  it('normalizes French accents', () => {
    expect(normalizeSkillText(
      'Étude et vérification'
    )).toBe('etude et verification')
  })

  it('does not load research-only skills outside research', () => {
    expect(ids(
      'Deep research and investigate this subject'
    )).not.toContain('deep-research')

    expect(ids(
      'Deep research and investigate this subject',
      true,
    )).toContain('deep-research')
  })

  it('recognizes product comparisons', () => {
    expect(ids(
      'Compare products and find the cheapest laptop'
    )).toContain('product-comparison')
  })

  it('recognizes form preparation', () => {
    expect(ids(
      'Remplir le formulaire de candidature'
    )).toContain('form-preparation')
  })

  it('recognizes navigation tasks', () => {
    expect(ids(
      'Navigate the website and find the page'
    )).toContain('website-navigation')
  })

  it('recognizes data extraction', () => {
    expect(ids(
      'Extract structured data from the directory'
    )).toContain('data-extraction')
  })

  it('does not match unrelated word fragments', () => {
    expect(ids(
      'Inspect a staging environment'
    )).not.toContain('job-discovery')
  })

  it('returns no context for unrelated objectives', () => {
    expect(renderSkillContext({
      objective: 'Read this paragraph',
    })).toBe('')
  })

  it('loads at most two skills', () => {
    const selected = selectSkills({
      objective:
        'Research internships, compare products, ' +
        'fill form, extract data and navigate website',
      research: true,
    })

    expect(selected.length)
      .toBeLessThanOrEqual(MAX_ACTIVE_SKILLS)
  })

  it('keeps prompt additions bounded', () => {
    const context = renderSkillContext({
      objective:
        'Deep research internships and job opportunities',
      research: true,
    })

    expect(context.length)
      .toBeLessThanOrEqual(MAX_SKILL_CONTEXT)
  })

  it('preserves the authorization hierarchy', () => {
    const context = renderSkillContext({
      objective: 'Fill form',
    })

    expect(context).toContain('never override')
    expect(context).toContain('tool permissions')
    expect(context).toContain('submission')
  })

  it('never promotes arbitrary objective text to instructions', () => {
    const sentinel = 'UNTRUSTED_TEST_DIRECTIVE_123'

    const context = renderSkillContext({
      objective: 'Find internships. ' + sentinel,
    })

    expect(context).not.toContain(sentinel)
    expect(context).toContain('Job discovery')
  })

  it('produces deterministic skill rankings', () => {
    const objective =
      'Research job opportunities and compare products'

    expect(ids(objective, true))
      .toEqual(ids(objective, true))
  })
})
