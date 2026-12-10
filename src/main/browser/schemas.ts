import { z } from 'zod'

export const engineSchema = z.enum(['duckduckgo', 'google', 'bing'])
const tabId = z.uuid()
const target = { tabId: tabId.optional() }
const url = z.string().trim().min(1).max(8192)
const ref = z.string().max(110).regex(/^[a-f0-9-]+:\d+:[a-f0-9-]+:\d+$/)
const element = { ...target, ref }
export const keySchema = z.enum([
  'Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete',
])
export const browserArguments = {
  'browser.navigate': z.strictObject({ ...target, url }),
  'browser.search': z.strictObject({ ...target, query: z.string().trim().min(1).max(2048) }),
  'browser.observe': z.strictObject({
    ...target,
    focus: z.string().trim().min(1).max(160).optional(),
  }),
  'browser.click': z.strictObject(element),
  'browser.type': z.strictObject({ ...element, text: z.string().max(16_000) }),
  'browser.select': z.strictObject({ ...element, label: z.string().min(1).max(240) }),
  'browser.scroll': z.strictObject({ ...target, ref: ref.optional(), x: z.number().int().min(-4000).max(4000).optional(), y: z.number().int().min(-4000).max(4000) }),
  'browser.press_key': z.strictObject({ ...target, key: keySchema }),
  'browser.screenshot': z.strictObject(target),
  'browser.wait': z.discriminatedUnion('until', [
    z.strictObject({ ...target, until: z.literal('load') }),
    z.strictObject({ ...target, until: z.literal('navigation'), sinceUrl: url }),
    z.strictObject({ ...target, until: z.literal('duration'), ms: z.number().int().min(0).max(10_000) }),
  ]),
  'browser.list_tabs': z.strictObject({}),
  'browser.open_tab': z.strictObject({ url: url.optional(), activate: z.boolean().optional() }),
  'browser.switch_tab': z.strictObject({ tabId }),
  'browser.close_tab': z.strictObject({ tabId }),
}
function command<Name extends keyof typeof browserArguments>(name: Name) {
  return z.strictObject({ name: z.literal(name), args: browserArguments[name] })
}
export const toolSchema = z.discriminatedUnion('name', [
  command('browser.navigate'),
  command('browser.search'),
  command('browser.observe'),
  command('browser.click'),
  command('browser.type'),
  command('browser.select'),
  command('browser.scroll'),
  command('browser.press_key'),
  command('browser.screenshot'),
  command('browser.wait'),
  command('browser.list_tabs'),
  command('browser.open_tab'),
  command('browser.switch_tab'),
  command('browser.close_tab'),
])
export const boundsSchema = z.strictObject({
  x: z.number().int().min(0).max(32_768), y: z.number().int().min(0).max(32_768),
  width: z.number().int().min(0).max(32_768), height: z.number().int().min(0).max(32_768),
}).nullable()
export const controlSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['back', 'forward', 'reload', 'stop', 'clear']) }),
  z.strictObject({ action: z.literal('address'), address: url }),
  z.strictObject({ action: z.literal('zoom'), direction: z.enum(['in', 'out', 'reset']) }),
  z.strictObject({ action: z.literal('engine'), engine: engineSchema }),
  z.strictObject({ action: z.literal('login'), id: z.uuid(), credentials: z.strictObject({
    username: z.string().max(256), password: z.string().max(2048),
  }).optional() }),
])
