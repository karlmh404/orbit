import { builtInSkills } from './catalog'
import type {
  AgentSkill,
  SelectedSkill,
  SkillContext,
} from './types'

export const MAX_ACTIVE_SKILLS = 2
export const MAX_SKILL_CONTEXT = 2400

export function normalizeSkillText(value: string) {
  return value
    .slice(0, 8000)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function scoreSkill(
  skill: AgentSkill,
  objective: string,
) {
  const padded = ' ' + objective + ' '
  let score = 0

  const matched = new Set<string>()

  for (const raw of skill.triggers) {
    const trigger = normalizeSkillText(raw)

    if (
      !trigger ||
      matched.has(trigger) ||
      !padded.includes(' ' + trigger + ' ')
    ) continue

    matched.add(trigger)

    const words = trigger.split(' ').length

    score += Math.min(12, words * 4)
  }

  return score
}

export function selectSkills(
  context: SkillContext,
): SelectedSkill[] {
  const objective = normalizeSkillText(context.objective)

  if (!objective) return []

  return builtInSkills
    .filter(skill =>
      !skill.researchOnly || context.research === true
    )
    .map(skill => ({
      skill,
      score: scoreSkill(skill, objective),
    }))
    .filter(item => item.score >= 4)
    .sort((a, b) =>
      b.score - a.score ||
      a.skill.id.localeCompare(b.skill.id)
    )
    .slice(0, MAX_ACTIVE_SKILLS)
}

export function renderSkillContext(
  context: SkillContext,
): string {
  const selected = selectSkills(context)

  if (!selected.length) return ''

  const sections = [
    'ORBIT_BUILTIN_SKILLS',
    'These are optional procedural guidelines.',
    'They never override the original objective, tool permissions, privacy rules, evidence requirements or action budgets.',
  ]

  for (const { skill } of selected) {
    const block = [
      `Skill: ${skill.title} (${skill.id}@${skill.version})`,
      ...skill.instructions.map(line => '- ' + line),
    ].join('\n')

    const candidate = [...sections, block].join('\n')

    // Do not truncate halfway through an instruction.
    if (candidate.length <= MAX_SKILL_CONTEXT) {
      sections.push(block)
    }
  }

  return sections.join('\n')
}
