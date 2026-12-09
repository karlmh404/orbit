import type { BrowserElement } from '../../shared/browser'
import type { Authorization } from './permissions'

import {
  matchApprovedFields,
  sameFormOrigin,
  type NativeFormTask,
} from '../../shared/application-form'

export function authorizeApplicationField(input: {
  task: NativeFormTask
  tool: string
  args: Record<string, unknown>
  element?: BrowserElement
  url: string
}): Authorization {
  const deny = (): Authorization => ({
    kind: 'deny',
    risk: 'sensitive',
    message: 'This field is outside the approved application data.',
  })

  if (!input.task.consent ||
      !sameFormOrigin(input.url, input.task.url)) {
    return deny()
  }

  if (!['browser.type', 'browser.select'].includes(input.tool)) {
    return deny()
  }

  const element = input.element

  if (!element || element.disabled ||
      element.ref !== input.args.ref) {
    return deny()
  }

  const match = matchApprovedFields(
    input.task.values, [element],
  )[0]

  if (!match || match.operation !== input.tool) {
    return deny()
  }

  const supplied = input.tool === 'browser.type'
    ? input.args.text
    : input.args.label

  if (
    typeof supplied !== 'string' ||
    supplied !== match.value ||
    supplied.length > 4000
  ) return deny()

  if (element.interaction !== 'prepare') {
    const allowedContactField =
      element.interaction === 'restricted' &&
      input.tool === 'browser.type' &&
      ['email', 'phone'].includes(match.field) &&
      element.role === 'textbox'

    if (!allowedContactField) return deny()
  }

  return {
    kind: 'allow',
    risk: 'reversible',
    message: 'Enter an explicitly approved application field.',
    pagePolicy: 'application_prepare',
  }
}
