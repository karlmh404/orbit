import { describe, expect, it } from 'vitest'

import {
  buildResearchReport,
  researchReportMarkdown,
} from '../src/shared/research-report'

import type {
  ResearchReportInput,
} from '../src/shared/research-report'

const source = 'https://example.com/internships'

const fixture: ResearchReportInput = {
  objective:
    '[deep-research] Find software engineering internships',
  status: 'partial',
  criteria: [
    'Location',
    'Duration',
    'Salary',
  ],
  actions: 12,
  modelRequests: 5,
  evidence: [
    {
      criterion: 'Location',
      excerpt: 'The internship is based in Paris.',
      source,
    },
    {
      criterion: 'Duration',
      excerpt: 'The internship lasts six months.',
      source,
    },
  ],
}

describe('Research report synthesis', () => {
  it('groups evidence by criterion', () => {
    const report = buildResearchReport(fixture)

    expect(report.covered).toBe(2)
    expect(report.total).toBe(3)
    expect(report.criteria[0].findings).toHaveLength(1)
    expect(report.missing).toEqual(['Salary'])
    expect(report.status).toBe('partial')
  })

  it('deduplicates citations across criteria', () => {
    const report = buildResearchReport(fixture)

    expect(report.sources).toHaveLength(1)
    expect(report.criteria[0].findings[0].sourceId).toBe(1)
    expect(report.criteria[1].findings[0].sourceId).toBe(1)
  })

  it('keeps multiple sources for a criterion', () => {
    const report = buildResearchReport({
      ...fixture,
      evidence: [
        ...fixture.evidence,
        {
          criterion: 'Location',
          excerpt: 'The office is located in central Paris.',
          source: 'https://example.org/careers',
        },
      ],
    })

    expect(report.sources).toHaveLength(2)
    expect(report.criteria[0].findings).toHaveLength(2)
  })

  it('does not duplicate identical findings', () => {
    const report = buildResearchReport({
      ...fixture,
      evidence: [
        ...fixture.evidence,
        fixture.evidence[0],
      ],
    })

    expect(report.criteria[0].findings).toHaveLength(1)
  })

  it('does not invent missing information', () => {
    const report = buildResearchReport({
      ...fixture,
      evidence: [],
    })

    expect(report.covered).toBe(0)
    expect(report.missing).toEqual(fixture.criteria)
    expect(report.sources).toEqual([])
  })

  it('rejects unknown criteria and redacted excerpts', () => {
    const report = buildResearchReport({
      ...fixture,
      evidence: [
        {
          criterion: 'Unknown criterion',
          excerpt: 'An unrelated recorded claim.',
          source,
        },
        {
          criterion: 'Salary',
          excerpt: 'Salary: [redacted]',
          source,
        },
      ],
    })

    expect(report.covered).toBe(0)
    expect(report.sources).toEqual([])
  })

  it('does not export unsafe or private citation URLs', () => {
    for (const url of [
      'javascript:alert(1)',
      'file:///home/user/private.txt',
      'https://user:password@example.com/',
      'https://example.com/?token=private',
      'https://example.com/[redacted]',
    ]) {
      const report = buildResearchReport({
        ...fixture,
        evidence: [
          { ...fixture.evidence[0], source: url },
        ],
      })

      expect(report.sources).toEqual([])
      expect(report.covered).toBe(1)
      expect(researchReportMarkdown(report))
        .not.toContain(url)
    }
  })

  it('exports Markdown with evidence and sources', () => {
    const markdown = researchReportMarkdown(
      buildResearchReport(fixture)
    )

    expect(markdown).toContain('# Orbit Research Report')
    expect(markdown).toContain('Criteria with evidence: 2/3')
    expect(markdown).toContain('Source 1')
    expect(markdown).toContain(source)
    expect(markdown).toContain('- Salary')
    expect(markdown).not.toContain('[deep-research]')
  })

  it('escapes source-provided Markdown and HTML', () => {
    const report = buildResearchReport({
      ...fixture,
      evidence: [
        {
          criterion: 'Location',
          excerpt: '<script>alert(1)</script>',
          source,
        },
      ],
    })

    const markdown = researchReportMarkdown(report)

    expect(markdown).not.toContain('<script>')
    expect(markdown).toContain('\\<script\\>')
  })
})
