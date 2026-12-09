import { useEffect, useState } from 'react'
import type { MemoryDocument } from '../../shared/memory'

import type { OrbitAPI } from '../../shared/orbit'
import type { JobApplication } from '../../shared/applications'

import {
  formFields, formLabels, makeFormObjective,
  safeFormURL, suggestFormValues,
  type FormValues, type FormField,
} from '../../shared/application-form'

export function ApplicationFormPanel({
  api, job, model, onClose, onStarted,
}: {
  api: OrbitAPI
  job: JobApplication
  model: string
  onClose(): void
  onStarted(): void
}) {
  const [url, setURL] = useState(job.url)
  const [values, setValues] = useState<FormValues>({})
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const [cvDocuments, setCVDocuments] =
    useState<MemoryDocument[]>([])

  const [selectedCV, setSelectedCV] = useState('')
  const [attachmentConsent, setAttachmentConsent] =
    useState(false)

  useEffect(() => {
    let active = true

    void api.memory.documents.list().then(result => {
      if (active && result.ok) {
        setCVDocuments(result.value.filter(
          item => item.format === 'pdf'
        ))
      }
    }).catch(() => {})

    return () => { active = false }
  }, [api])

  async function exportCV() {
    if (!selectedCV) return

    setBusy(true)
    setMessage('')

    try {
      const result =
        await api.memory.documents.exportPDF(selectedCV)

      if (!result.ok) {
        setMessage(result.message)
      } else if (result.value) {
        setMessage(
          result.value.name +
          ' exported. You can attach it manually on the application website.'
        )
      }
    } catch {
      setMessage('Could not export the selected PDF.')
    } finally {
      setBusy(false)
    }
  }

  const approvedURL = safeFormURL(url)

  function update(field: FormField, value: string) {
    setValues(previous => ({
      ...previous,
      [field]: value,
    }))
    setConsent(false)
  }

  async function importProfile() {
    setBusy(true)
    setMessage('')
    setConsent(false)

    try {
      const result = await api.memory.list()

      if (!result.ok) {
        setMessage(result.message)
        return
      }

      const suggestions = suggestFormValues(result.value)

      setValues(previous => {
        const next = { ...previous }

        for (const field of formFields) {
          if (!next[field] && suggestions[field]) {
            next[field] = suggestions[field]
          }
        }

        return next
      })

      setMessage(
        'Review imported values. Conflicting or unknown fields were left blank.'
      )
    } catch {
      setMessage('Could not read the saved profile.')
    } finally {
      setBusy(false)
    }
  }

  async function importLetter() {
    setBusy(true)
    setConsent(false)
    setMessage('')

    try {
      const result = await api.applications.getDraft(job.id)

      if (!result.ok) {
        setMessage(result.message)
      } else if (!result.value) {
        setMessage('Prepare and save a motivation letter first.')
      } else if (result.value.jobUpdatedAt !== job.updatedAt) {
        setMessage('Review the outdated saved draft before using it.')
      } else {
        update('coverLetter', result.value.draft.letter)
      }
    } catch {
      setMessage('Could not load the saved letter.')
    } finally {
      setBusy(false)
    }
  }

  async function fill() {
    if (!consent || !approvedURL) return

    setBusy(true)
    setMessage('')

    try {
      const approved: FormValues = {}

      for (const field of formFields) {
        const value = values[field]?.trim()

        if (value) approved[field] = value
      }

      const cv = cvDocuments.find(
        item => item.id === selectedCV
      )

      const objective = makeFormObjective(
        approvedURL,
        approved,
        cv && attachmentConsent
          ? {
              documentId: cv.id,
              sha256: cv.sha256,
              consent: true,
            }
          : undefined,
      )

      const result = await api.agent.start({
        objective,
        model: model || 'native-form',
        allowedHosts: [new URL(approvedURL).hostname],
        budgets: {
          actions: 40,
          minutes: 5,
          recoveries: 2,
        },
      })

      if (!result.ok) {
        setMessage(result.message)
        return
      }

      setValues({})
      setConsent(false)
      onStarted()
    } catch {
      setMessage(
        'Check the HTTPS form URL and approved field values.'
      )
    } finally {
      setBusy(false)
    }
  }

  return <section className="memory-editor">
    <h2>Fill application form</h2>

    <p>{job.title} · {job.company}</p>

    <label>Direct application form URL
      <input
        value={url}
        disabled={busy}
        maxLength={2000}
        onChange={event => {
          setURL(event.target.value)
          setConsent(false)
          setAttachmentConsent(false)
        }}
      />
    </label>

    <div className="memory-actions">
      <button disabled={busy}
        onClick={() => void importProfile()}>
        Load saved profile
      </button>

      <button disabled={busy}
        onClick={() => void importLetter()}>
        Load saved letter
      </button>
    </div>

    <div className="application-fields">
      {formFields.filter(field =>
        field !== 'coverLetter'
      ).map(field =>
        <label key={field}>
          {formLabels[field]}
          <input
            disabled={busy}
            value={values[field] ?? ''}
            maxLength={
              field === 'linkedin' ||
              field === 'portfolio' ? 500 : 240
            }
            onChange={event =>
              update(field, event.target.value)
            }
          />
        </label>
      )}
    </div>

    <label>CV / application attachment
      <select value={selectedCV}
        disabled={busy}
        onChange={event => {
          setSelectedCV(event.target.value)
          setConsent(false)
          setAttachmentConsent(false)
        }}>
        <option value="">Select a saved PDF</option>
        {cvDocuments.map(item =>
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        )}
      </select>
    </label>

    <button disabled={busy || !selectedCV}
      onClick={() => void exportCV()}>
      Export selected PDF
    </button>

    {selectedCV && <label className="application-checkbox">
      <input type="checkbox"
        disabled={busy}
        checked={attachmentConsent}
        onChange={event => {
          setAttachmentConsent(event.target.checked)
          setConsent(false)
        }}
      />
      I approve attaching this exact PDF to the selected website.
      The website may process the file immediately.
    </label>}

    <p className="memory-count">
      Native attachments support visible PDF-compatible CV fields
      and files up to 5 MB. No AI file access.
    </p>

    <label>Cover letter
      <textarea
        disabled={busy}
        rows={10}
        maxLength={4000}
        value={values.coverLetter ?? ''}
        onChange={event =>
          update('coverLetter', event.target.value)
        }
      />
    </label>

    <p className="memory-count">
      Destination: {approvedURL
        ? new URL(approvedURL).origin
        : 'Enter a valid HTTPS application URL'}
    </p>

    <label className="application-checkbox">
      <input
        type="checkbox"
        disabled={busy}
        checked={consent}
        onChange={event =>
          setConsent(event.target.checked)
        }
      />
      I approve entering these values on this website.
      No ChatGPT calls or automatic submission.
    </label>

    {message && <p role="status">{message}</p>}

    <div className="memory-actions">
      <button disabled={busy} onClick={onClose}>
        Close
      </button>

      <button className="memory-primary"
        disabled={
          busy || !approvedURL || !consent ||
          (!Object.values(values).some(value => value.trim()) &&
            !(selectedCV && attachmentConsent))
        }
        onClick={() => void fill()}>
        {busy ? 'Preparing…' : 'Prepare approved application'}
      </button>
    </div>
  </section>
}
