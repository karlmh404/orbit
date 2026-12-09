import type { BrowserErrorCode, BrowserResult } from '../../shared/browser'

export class BrowserFault extends Error {
  constructor(readonly code: BrowserErrorCode, message: string) { super(message) }
}

export function failure(error: unknown): BrowserResult<never> {
  const fault = error instanceof BrowserFault ? error :
    new BrowserFault('browser_error', 'Chromium could not complete the browser operation.')
  return { ok: false, error: { code: fault.code, message: fault.message } }
}
