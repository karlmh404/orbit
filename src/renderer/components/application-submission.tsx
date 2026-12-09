import { useState } from 'react'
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

  async function save() {
    if (!consent || confirmation.trim().length < 8) return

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

    <label>Submission confirmation
      <textarea
        rows={4}
        maxLength={1000}
        disabled={busy}
        value={confirmation}
        placeholder="Confirmation message or application reference"
        onChange={event => {
          setConfirmation(event.target.value)
          setConsent(false)
        }}
      />
    </label>

    <label className="application-checkbox">
      <input
        type="checkbox"
        checked={consent}
        disabled={busy}
        onChange={event => setConsent(event.target.checked)}
      />
      I confirm this application was successfully submitted.
    </label>

    {error && <p role="alert" className="memory-error">
      {error}
    </p>}

    <div className="memory-actions">
      <button disabled={busy} onClick={onClose}>
        Cancel
      </button>

      <button
        className="memory-primary"
        disabled={
          busy || !consent ||
          confirmation.trim().length < 8
        }
        onClick={() => void save()}
      >
        Record confirmed submission
      </button>
    </div>
  </section>
}
