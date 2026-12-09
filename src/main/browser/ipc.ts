import { BrowserFault, failure } from './errors'
import { boundsSchema, controlSchema } from './schemas'
import type { createWorkspace } from './workspace'

export function registerBrowserIpc(handle: (channel: string, run: (value: unknown) => unknown) => void,
  browser: Awaited<ReturnType<typeof createWorkspace>>) {
  handle('browser:state', browser.state)
  handle('browser:execute', (value) => browser.execute(value))
  handle('browser:control', (value) => {
    const parsed = controlSchema.safeParse(value)
    if (!parsed.success) return failure(new BrowserFault('invalid_arguments', 'Invalid browser control arguments.'))
    return browser.control(parsed.data)
  })
  handle('browser:bounds', (value) => {
    const parsed = boundsSchema.safeParse(value)
    if (parsed.success) browser.bounds(parsed.data)
  })
}
