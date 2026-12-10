export interface AgentSkill {
  id: string
  version: number
  title: string
  description: string
  triggers: readonly string[]
  instructions: readonly string[]
  researchOnly?: boolean
}

export interface SelectedSkill {
  skill: AgentSkill
  score: number
}

export interface SkillContext {
  objective: string
  research?: boolean
}
