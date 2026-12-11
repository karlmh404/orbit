import * as React from 'react'
import type { AgentRun } from '../../shared/agent'
import { terminalRun } from '../../shared/agent'
import {
  buildResearchReport,
  researchReportMarkdown,
} from '../../shared/research-report'

export function shouldShowResearchReport(
  task: AgentRun | null | undefined,
): boolean {
  return !!task &&
    task.objective.startsWith('[deep-research]') &&
    terminalRun(task.status)
}

export function ResearchReportPanel({
  task,
}: {
  task: AgentRun
}) {
  const report = React.useMemo(
    () => buildResearchReport(task),
    [task],
  )

  const [feedback, setFeedback] = React.useState('')

  const coverage = report.total
    ? Math.round(report.covered / report.total * 100)
    : 0

  const sourceFor = (id?: number) =>
    report.sources.find(source => source.id === id)

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback(label + ' copied.')
    } catch {
      setFeedback('Clipboard unavailable.')
    }
  }

  function download() {
    const blob = new Blob(
      [researchReportMarkdown(report)],
      { type: 'text/markdown;charset=utf-8' },
    )

    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')

    link.href = url
    link.download =
      'orbit-research-' +
      new Date().toISOString().slice(0, 10) +
      '.md'

    document.body.appendChild(link)

    try {
      link.click()
      setFeedback('Markdown download requested.')
    } catch {
      setFeedback('Download unavailable. Use Copy Markdown.')
    } finally {
      link.remove()
      window.setTimeout(
        () => URL.revokeObjectURL(url),
        1000,
      )
    }
  }

  return (
    <section
      className="orbit-research-report"
      aria-label="Research report"
    >
      <header className="orbit-report-heading">
        <div>
          <span className="orbit-report-kicker">
            Deep Research
          </span>
          <h3>Research report</h3>
        </div>

        <span
          className="orbit-report-status"
          data-status={report.status}
        >
          {report.status}
        </span>
      </header>

      <p className="orbit-report-objective">
        {report.objective}
      </p>

      <div className="orbit-report-metrics">
        <div>
          <strong>
            {report.covered}/{report.total}
          </strong>
          <span>Criteria covered</span>
        </div>

        <div>
          <strong>{report.sources.length}</strong>
          <span>Sources</span>
        </div>

        <div>
          <strong>{report.modelRequests}</strong>
          <span>AI requests</span>
        </div>
      </div>

      <div
        className="orbit-report-progress"
        role="progressbar"
        aria-label="Research evidence coverage"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={coverage}
      >
        <div style={{ width: `${coverage}%` }} />
      </div>

      <p className="orbit-report-note">
        Source excerpts are verified against collected
        observations. They are not independent proof
        that every source claim is true.
      </p>

      <div className="orbit-report-actions">
        <button
          type="button"
          onClick={() => void copy(
            researchReportMarkdown(report),
            'Markdown report',
          )}
        >
          Copy Markdown
        </button>

        <button
          type="button"
          onClick={download}
        >
          Download .md
        </button>
      </div>

      {!!feedback && (
        <p
          className="orbit-report-feedback"
          role="status"
        >
          {feedback}
        </p>
      )}

      <div className="orbit-report-section">
        <h4>Findings</h4>

        {!report.criteria.length && (
          <p>No research criteria were established.</p>
        )}

        {report.criteria.map((item, index) => (
          <article
            className="orbit-report-finding"
            key={item.criterion}
          >
            <header>
              <span>{index + 1}.</span>

              <strong>{item.criterion}</strong>

              <span
                className="orbit-report-finding-state"
                data-covered={item.covered}
              >
                {item.covered ? 'Evidence' : 'Missing'}
              </span>
            </header>

            {!item.covered && (
              <p className="orbit-report-note">
                No verified excerpt collected.
              </p>
            )}

            {item.findings.map((finding, i) => {
              const source = sourceFor(
                finding.sourceId,
              )

              return (
                <div
                  className="orbit-report-excerpt"
                  key={i}
                >
                  <blockquote>
                    {finding.excerpt}
                  </blockquote>

                  {source ? (
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={source.url}
                    >
                      [{source.id}] {source.hostname}
                    </a>
                  ) : (
                    <small>
                      Source link unavailable
                    </small>
                  )}
                </div>
              )
            })}
          </article>
        ))}
      </div>

      {!!report.missing.length && (
        <div className="orbit-report-section">
          <h4>Missing information</h4>
          <ul>
            {report.missing.map(criterion => (
              <li key={criterion}>
                {criterion}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="orbit-report-section">
        <h4>Sources</h4>

        {!report.sources.length && (
          <p className="orbit-report-note">
            No linkable sources collected.
          </p>
        )}

        {report.sources.map(source => (
          <div
            className="orbit-report-source"
            key={source.id}
          >
            <div>
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                [{source.id}] {source.hostname}
              </a>

              <small>{source.url}</small>
            </div>

            <button
              type="button"
              onClick={() => void copy(
                source.url,
                'Source URL',
              )}
            >
              Copy
            </button>
          </div>
        ))}
      </div>

      <footer className="orbit-report-note">
        {report.actions} browser and reader actions.
        {' '}No additional AI requests for report generation.
      </footer>
    </section>
  )
}
