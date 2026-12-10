import { describe, expect, it } from 'vitest'
import { parseDecision } from '../src/main/agent/protocol'
import {
  compileWorkflow,
  matchesWorkflowControl,
} from '../src/main/agent/workflow'
import type {
  ObservationRecord,
} from '../src/main/agent/context'

const makeRef = (n: number) =>
  `aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1:` +
  `bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:${n}`

const record: ObservationRecord = {
  id: 1,
  version: 1,
  page: {
    url: 'https://example.com/',
    title: 'Workflow fixture',
    text: 'Example form',
    truncated: false,
    elements: [
      {
        ref: makeRef(1),
        label: 'Display name',
        role: 'textbox',
        disabled: false,
        interaction: 'prepare',
      },
      {
        ref: makeRef(2),
        label: 'Region',
        role: 'combobox',
        disabled: false,
        interaction: 'prepare',
        options: ['North', 'South'],
      },
    ],
  },
}

const valid = {
  kind: 'workflow',
  observation: 1,
  steps: [
    {
      operation: 'type',
      ref: makeRef(1),
      text: 'Orbit',
    },
    {
      operation: 'select',
      ref: makeRef(2),
      label: 'South',
    },
  ],
}

describe('Workflow compiler', () => {
  it('compiles a valid same-page sequence', () => {
    const decision = parseDecision(JSON.stringify(valid))

    if (decision?.kind !== 'workflow') {
      throw new Error('Invalid test decision')
    }

    const compiled = compileWorkflow(
      decision, record, 'Enter Orbit and select South.',
    )

    expect(compiled?.map(step => step.action.tool))
      .toEqual(['browser.type', 'browser.select'])
  })

  it('rejects click and submission operations', () => {
    expect(parseDecision(JSON.stringify({
      ...valid,
      steps: [
        valid.steps[0],
        {
          operation: 'click',
          ref: makeRef(2),
        },
      ],
    }))).toBeUndefined()
  })

  it('rejects executable or unexpected properties', () => {
    expect(parseDecision(JSON.stringify({
      ...valid,
      javascript: 'document.forms[0].submit()',
    }))).toBeUndefined()
  })

  it('rejects oversized workflows', () => {
    expect(parseDecision(JSON.stringify({
      ...valid,
      steps: Array.from(
        { length: 6 },
        () => valid.steps[0],
      ),
    }))).toBeUndefined()
  })

  it('rejects multiple operations on the same ref', () => {
    const decision = parseDecision(JSON.stringify({
      ...valid,
      steps: [valid.steps[0], valid.steps[0]],
    }))

    if (decision?.kind !== 'workflow') {
      throw new Error('Invalid test decision')
    }

    expect(compileWorkflow(
      decision, record, 'Enter Orbit.',
    )).toBeUndefined()
  })

  it('rejects controls whose identity has changed', () => {
    const original = record.page.elements[0]

    expect(matchesWorkflowControl(original, {
      ...original,
      label: 'New field',
    })).toBe(false)

    expect(matchesWorkflowControl(original, {
      ...original,
      disabled: true,
    })).toBe(false)

    expect(matchesWorkflowControl(original, {
      ...original,
      interaction: 'restricted',
    })).toBe(false)
  })
})
