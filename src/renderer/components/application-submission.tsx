import { useState } from 'react'
import {
  detectSubmission,
  formatSubmissionEvidence,
  type SubmissionEvidence,
} from '../../shared/submission-verification'
import type { OrbitAPI } from '../../shared/orbit'
import type {
  JobApplication,
} from '../../shared/applications'

export function SubmissionPanel({
  api, job, onClose, onSaved,
}: {
  api: OrbitAPI
  job: JobApplication
  onClose(): void
  onSaved(): void
}) {
  const [confirmation, setConfirmation] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [evidence, setEvidence] =
    useState<SubmissionEvidence>()

  const [scanning, setScanning] = useState(false)
  const [scanMessage, setScanMessage] = useState('')

  async function scanBrowser() {
    setScanning(true)
    setEvidence(undefined)
    setScanMessage('')
    setConsent(false)
    setConfirmation('')
    setError('')

    try {
      const state = await api.browser.state()

      if (state.agentLocked) {
        setScanMessage(
          'Finish or stop the active agent task first.'
        )
        return
      }

      const tab = state.tabs.find(
        item => item.id === state.activeId
      )

      if (!tab || tab.loading || tab.error) {
        setScanMessage(
          'Open the application confirmation page in Orbit first.'
        )
        return
      }

      const observed = await api.browser.execute({
        name: 'browser.observe',
        args: { tabId: tab.id },
      })

      if (!observed.ok) {
        setScanMessage(
          'Could not inspect the current browser page.'
        )
        return
      }

      const latestState = await api.browser.state()

      const latestTab = latestState.tabs.find(
        item => item.id === tab.id
      )

      if (
        latestState.agentLocked ||
        latestState.activeId !== tab.id ||
        !latestTab ||
        latestTab.loading ||
        latestTab.error ||
        latestTab.url !== tab.url ||
        observed.value.url !== latestTab.url
      ) {
        setScanMessage(
          'The browser page changed. Scan again.'
        )
        return
      }

      const detected = detectSubmission(observed.value)

      if (!detected) {
        setScanMessage(
          'No clear submission confirmation found. ' +
          'Check the website manually. ' +
          'The application status has not changed.'
        )
        return
      }

      setEvidence(detected)
      setConfirmation(
        formatSubmissionEvidence(detected)
      )

      setScanMessage(
        'A confirmation message was detected. ' +
        'Check that it belongs to this exact application.'
      )
    } catch {
      setScanMessage(
        'Browser confirmation scanning is unavailable.'
      )
    } finally {
      setScanning(false)
    }
  }

  async function save() {
    if (
      scanning || !consent ||
      confirmation.trim().length < 8
    ) return

    setBusy(true)
    setError('')

    try {
      const result = await api.applications.confirmSubmission({
        id: job.id,
        expectedJobUpdatedAt: job.updatedAt,
        confirmation,
        consent: true,
      })

      if (result.ok) onSaved()
      else setError(result.message)
    } catch {
      setError('Could not record this submission.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="memory-editor">
    <h2>Confirm application submission</h2>

    <p>{job.title} · {job.company}</p>

    <p className="memory-count">
      Record a submission only after you have received
      confirmation from the employer or recruitment website.
      This does not send an application.
    </p>

    <div className="memory-actions">
      <button
        disabled={busy || scanning}
        onClick={() => void scanBrowser()}>
        {scanning
          ? 'Scanning browser…'
          : 'Detect confirmation from browser'}
      </button>
    </div>

    {scanMessage && <p role="status">
      {scanMessage}
    </p>}

    {evidence && <article className="memory-card">
      <h3>Detected browser confirmation</h3>

      <p>{evidence.excerpt}</p>

      <p>{evidence.source}</p>

      <p className="memory-count">
        This is a confirmation candidate, not independent
        proof that this exact opportunity was submitted.
      </p>
    </article>}

    <label>Submission confirmation
      <textarea
        rows={4}
        maxLength={1000}
        disabled={busy || scanning}
        value={confirmation}
        placeholder="Confirmation message or application reference"
        onChange={event => {
          setConfirmation(event.target.value)
          setEvidence(undefined)
          setConsent(false)
        }}
      />
    </label>

    <label className="application-checkbox">
      <input
        type="checkbox"
        checked={consent}
        disabled={busy || scanning}
        onChange={event => setConsent(event.target.checked)}
      />
      I confirm this application was successfully submitted.
    </label>

    {error && <p role="alert" className="memory-error">
      {error}
    </p>}

    <div className="memory-actions">
      <button disabled={busy || scanning} onClick={onClose}>
        Cancel
      </button>

      <button
        className="memory-primary"
        disabled={
          busy || scanning || !consent ||
          confirmation.trim().length < 8
        }
        onClick={() => void save()}
      >
        Record confirmed submission
      </button>
    </div>
  </section>
}
