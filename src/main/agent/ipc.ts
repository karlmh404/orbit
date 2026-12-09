import { commandSchema, startSchema } from './protocol'
import type { createAgent } from './engine'

export function registerAgentIpc(handle: (channel: string, run: (value: unknown) => unknown) => void,
  agent: ReturnType<typeof createAgent>) {
  handle('agent:state', agent.snapshot)
  handle('agent:history', agent.history)
  handle('agent:start', (value) => {
    const input = startSchema.safeParse(value)
    return input.success ? agent.start(input.data) : { ok: false, message: 'Enter an objective, valid browser scope and task budgets.' }
  })
  handle('agent:command', (value) => {
    const input = commandSchema.safeParse(value)
    if (!input.success) return { ok: false, message: 'Invalid task command.' }
    const { id, action } = input.data
    return agent.command(id, action, 'approvalId' in input.data ? input.data.approvalId : undefined)
  })
}
