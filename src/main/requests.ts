import { z } from 'zod'

export const requestId = z.uuid()
export const chatRequest = z.strictObject({
  id: requestId,
  model: z.string().min(1).max(200),
  messages: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']),
    content: z.string().min(1).max(64_000),
  })).min(1).max(41),
}).refine(({ messages }) => messages.at(-1)?.role === 'user' &&
  messages.every(({ content, role }, index) => content.trim() &&
    role === (index % 2 === 0 ? 'user' : 'assistant')) &&
  messages.reduce((length, message) => length + message.content.length, 0) <= 128_000)
