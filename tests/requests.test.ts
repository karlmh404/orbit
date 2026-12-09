import { expect, it } from 'vitest'
import { chatRequest } from '../src/main/requests'

it('accepts a user prompt and rejects non-conversation roles, unknown fields and oversized input', () => {
  const request = {
    id: '12345678-1234-4234-8234-123456789012',
    model: 'model',
    messages: [{ role: 'user', content: 'Hello' }],
  }
  expect(chatRequest.safeParse(request).success).toBe(true)
  expect(chatRequest.safeParse({ ...request, instructions: 'unexpected' }).success).toBe(false)
  for (const message of [
    { role: 'developer', content: 'Hello' },
    { role: 'user', content: ' ' },
    { role: 'user', content: 'a'.repeat(64_001) },
  ]) expect(chatRequest.safeParse({ ...request, messages: [message] }).success).toBe(false)
})
