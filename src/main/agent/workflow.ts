import type { BrowserElement } from '../../shared/browser'
import type { ObservationRecord } from './context'
import type { Decision } from './protocol'
import { clean } from './redact'

export type WorkflowDecision = Extract<
  Decision, { kind: 'workflow' }
>

export interface CompiledStep {
  action: Extract<Decision, { kind: 'action' }>
  control: BrowserElement
}

export function matchesWorkflowControl(
  expected: BrowserElement,
  current?: BrowserElement,
) {
  return !!current &&
    current.ref === expected.ref &&
    current.label === expected.label &&
    current.role === expected.role &&
    current.interaction === 'prepare' &&
    !current.disabled
}

export function compileWorkflow(
  decision: WorkflowDecision,
  record: ObservationRecord,
  objective: string,
): CompiledStep[] | undefined {
  if (
    decision.observation !== record.id ||
    record.page.obstacle ||
    record.page.intervention ||
    decision.steps.length < 2 ||
    decision.steps.length > 5
  ) return

  const result: CompiledStep[] = []
  const seen = new Set<string>()

  for (const step of decision.steps) {
    if (seen.has(step.ref)) return

    const control = record.page.elements.find(
      element => element.ref === step.ref
    )

    if (
      !control ||
      control.disabled ||
      control.interaction !== 'prepare'
    ) return

    const value = step.operation === 'type'
      ? step.text : step.label

    // A workflow does not grant permission to disclose
    // new data. Every value must be explicitly supplied.
    if (
      !value ||
      !objective.includes(value) ||
      clean(value, 300).includes('[redacted]')
    ) return

    if (step.operation === 'type') {
      if (control.role !== 'textbox') return

      result.push({
        control: { ...control },
        action: {
          kind: 'action',
          tool: 'browser.type',
          args: {
            ref: step.ref,
            text: step.text,
          },
        },
      })
    } else {
      if (
        control.role !== 'combobox' ||
        !control.options?.includes(step.label)
      ) return

      result.push({
        control: { ...control },
        action: {
          kind: 'action',
          tool: 'browser.select',
          args: {
            ref: step.ref,
            label: step.label,
          },
        },
      })
    }

    seen.add(step.ref)
  }

  return result
}
