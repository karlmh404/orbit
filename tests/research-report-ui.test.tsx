import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  ResearchReportPanel,
  shouldShowResearchReport,
} from '../src/renderer/components/research-report'

import type { AgentRun } from '../src/shared/agent'

const task: AgentRun = {
  id: 'report-test',
  objective: '[deep-research] Find internships',
  status: 'partial',
  model: 'test',
  budgets: {
    actions: 50,
    minutes: 15,
    recoveries: 3,
  },
  plan: ['Collect sources'],
  criteria: ['Location', 'Salary'],
  evidence: [{
    criterion: 'Location',
    excerpt: 'The internship is based in Paris.',
    source: 'https://example.com/internships',
  }],
  events: [],
  actions: 10,
  modelRequests: 4,
  verified: 1,
  failures: 0,
  recoveries: 0,
  startedAt: 0,
}

function render(value: AgentRun) {
  return renderToStaticMarkup(
    createElement(ResearchReportPanel, {
      task: value,
    })
  )
}

describe('Research report interface', () => {
  it('displays terminal Deep Research runs', () => {
    for (const status of [
      'completed',
      'partial',
      'failed',
      'cancelled',
    ] as const) {
      expect(
        shouldShowResearchReport({
          ...task, status,
        })
      ).toBe(true)
    }
  })

  it('preserves ordinary and running tasks', () => {
    expect(
      shouldShowResearchReport({
        ...task,
        objective: 'Navigate to a website',
      })
    ).toBe(false)

    expect(
      shouldShowResearchReport({
        ...task,
        status: 'running',
      })
    ).toBe(false)

    expect(
      shouldShowResearchReport(null)
    ).toBe(false)
  })

  it('renders evidence and missing criteria', () => {
    const html = render(task)

    expect(html).toContain('Research report')
    expect(html).toContain('The internship is based in Paris.')
    expect(html).toContain('Missing information')
    expect(html).toContain('Salary')
    expect(html).toContain('https://example.com/internships')
    expect(html).toContain('Copy Markdown')
    expect(html).toContain('Download .md')
  })

  it('supports empty reports', () => {
    const html = render({
      ...task,
      evidence: [],
      verified: 0,
      status: 'failed',
    })

    expect(html).toContain(
      'No verified excerpt collected.'
    )

    expect(html).toContain(
      'No linkable sources collected.'
    )
  })

  it('escapes untrusted source content', () => {
    const html = render({
      ...task,
      evidence: [{
        criterion: 'Location',
        excerpt: '<script>alert(1)</script>',
        source: 'javascript:alert(1)',
      }],
    })

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('Source link unavailable')
  })
})
