import { useEffect, useState } from 'react'
import { CampaignsPanel } from './campaigns'
import { SubmissionPanel } from './application-submission'
import {
  canRecordSubmission,
} from '../../shared/application-submission'
import { ApplicationFormPanel } from './application-form'
import { applicationPackage } from '../../shared/application-package'
import {
  Briefcase, Plus, Search, Play, Pencil, Trash2,
} from 'lucide-react'
import { applicationStatuses } from '../../shared/applications'
import type {
  ApplicationInput, JobApplication, ApplicationStatus,
  ApplicationDraft,
} from '../../shared/applications'
import type { AccountState, OrbitAPI } from '../../shared/orbit'
import type { MemoryDocument } from '../../shared/memory'
import type { AgentRun } from '../../shared/agent'

const empty: ApplicationInput = {
  company: '',
  title: '',
  location: '',
  url: '',
  status: 'found',
  notes: '',
}

export function ApplicationsPanel({
  api, account, openAgent,
}: {
  api: OrbitAPI
  account?: AccountState
  openAgent(): void
}) {
  const [jobs, setJobs] = useState<JobApplication[]>([])
  const [submissionJob, setSubmissionJob] =
    useState<JobApplication>()
  const [formJob, setFormJob] = useState<JobApplication>()
  const [documents, setDocuments] = useState<MemoryDocument[]>([])
  const [form, setForm] = useState<ApplicationInput>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState(
    'Software engineering, AI or machine learning'
  )
  const [location, setLocation] = useState('Paris / Île-de-France')
  const [start, setStart] = useState('February 2027')
  const [duration, setDuration] = useState('6 months')
  const [useMemory, setUseMemory] = useState(false)
  const [document, setDocument] = useState('')
  const [model, setModel] = useState('')
  const [latest, setLatest] = useState<AgentRun | null>(null)

  const [draftJob, setDraftJob] = useState<JobApplication>()
  const [draftLanguage, setDraftLanguage] =
    useState<'fr' | 'en'>('fr')
  const [draftDocument, setDraftDocument] = useState('')
  const [draftConsent, setDraftConsent] = useState(false)
  const [draft, setDraft] = useState<ApplicationDraft>()
  const [copied, setCopied] = useState(false)

  const [draftOrigin, setDraftOrigin] = useState<{
    language: 'fr' | 'en'
    document: string
  }>()

  const [draftSavedAt, setDraftSavedAt] = useState<number>()
  const [staleDraft, setStaleDraft] = useState(false)

  async function openDraft(job: JobApplication) {
    setBusy(true)
    setError('')
    setDraftJob(job)
    setDraft(undefined)
    setDraftOrigin(undefined)
    setDraftSavedAt(undefined)
    setStaleDraft(false)
    setDraftConsent(false)
    setCopied(false)

    try {
      const result = await api.applications.getDraft(job.id)

      if (!result.ok) {
        setError(result.message)
        return
      }

      if (result.value) {
        const saved = result.value

        setDraft(saved.draft)
        setDraftLanguage(saved.language)
        setDraftDocument(saved.document)

        setDraftOrigin({
          language: saved.language,
          document: saved.document,
        })

        setDraftSavedAt(saved.savedAt)
        setStaleDraft(saved.jobUpdatedAt !== job.updatedAt)
      }
    } catch {
      setError('Could not restore the saved draft.')
    } finally {
      setBusy(false)
    }
  }

  async function persistDraft() {
    if (!draftJob || !draft || !draftOrigin) return

    setBusy(true)
    setError('')

    try {
      const result = await api.applications.saveDraft({
        id: draftJob.id,
        expectedJobUpdatedAt: draftJob.updatedAt,
        language: draftOrigin.language,
        document: draftOrigin.document,
        draft,
      })

      if (result.ok) {
        setDraft(result.value.draft)
        setDraftSavedAt(result.value.savedAt)
        setStaleDraft(false)
      } else {
        setError(
          result.message +
          ' Reopen the opportunity if it has changed.'
        )
      }
    } catch {
      setError('Could not save the application draft.')
    } finally {
      setBusy(false)
    }
  }

  async function copyPackage() {
    if (!draftJob || !draft || !draftOrigin) return

    try {
      await navigator.clipboard.writeText(
        applicationPackage(
          draftJob, draft, draftOrigin.language,
        )
      )
      setCopied(true)
    } catch {
      setError('Clipboard unavailable.')
    }
  }

  async function prepareApplication() {
    if (!draftJob || !draftConsent || !selectedModel) return

    setBusy(true)
    setError('')
    setDraft(undefined)
    setCopied(false)

    try {
      const result = await api.applications.prepare({
        id: draftJob.id,
        model: selectedModel,
        language: draftLanguage,
        document: draftDocument,
        consent: true,
      })

      if (result.ok) {
        setDraft(result.value)
        setDraftOrigin({
          language: draftLanguage,
          document: draftDocument,
        })
        setDraftSavedAt(undefined)
        setStaleDraft(false)
      }
      else setError(result.message)
    } catch {
      setError('Could not prepare the application.')
    } finally {
      setBusy(false)
    }
  }

  async function copyDraft() {
    if (!draft) return

    try {
      await navigator.clipboard.writeText(draft.letter)
      setCopied(true)
    } catch {
      setError('Clipboard unavailable. Select and copy the letter manually.')
    }
  }

  async function refresh() {
    try {
      const result = await api.applications.list()
      if (result.ok) setJobs(result.value)
      else setError(result.message)
    } catch {
      setError('Application storage is unavailable.')
    }
  }

  useEffect(() => {
    void refresh()
    void api.memory.documents.list().then(result => {
      if (result.ok) setDocuments(result.value)
    }).catch(() => {})
    void api.agent.state().then(setLatest).catch(() => {})
    return api.agent.onState(setLatest)
  }, [api])

  const selectedModel = account?.models.some(
    item => item.slug === model
  ) ? model : account?.models[0]?.slug ?? ''

  async function save() {
    if (!form) return
    setBusy(true)
    setError('')

    try {
      const result = await api.applications.save(form)

      if (result.ok) {
        setForm(undefined)
        await refresh()
      } else setError(result.message)
    } catch {
      setError('Could not save this application.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    if (!window.confirm('Delete this application record?')) return

    setBusy(true)
    try {
      const result = await api.applications.remove(id)
      if (!result.ok) setError(result.message)
      else await refresh()
    } catch {
      setError('Could not delete the application.')
    } finally {
      setBusy(false)
    }
  }

  async function launchResearch() {
    setBusy(true)
    setError('')

    try {
      if (!target.trim() || !location.trim() ||
          !start.trim() || !duration.trim()) {
        setError('Complete the campaign criteria.')
        return
      }

      if (useMemory && document &&
          /[\[\],\r\n]/.test(document)) {
        setError('Rename the selected document before using it.')
        return
      }

      const prefix = useMemory
        ? document ? `[memory:${document}] ` : '[memory] '
        : ''

      const objective = prefix + [
        'Find a currently available internship.',
        `Target: ${target.trim()}.`,
        `Location: ${location.trim()}.`,
        `Start: around ${start.trim()}.`,
        `Duration: ${duration.trim()}.`,
        'Use concise search queries and direct job listings.',
        'Prefer official employer career pages.',
        'Review relevance before interacting with a page.',
        'Save verified source evidence as you go.',
        'Return company, title, location, duration, start date,',
        'required skills and the exact job listing URL.',
        'State unknown information honestly.',
        'Reject optional cookies when possible.',
        'Do not include personal data in searches.',
        'Do not submit an application or upload documents.',
        'Complete independently within the action budget.',
      ].join(' ')

      const result = await api.agent.start({
        objective,
        model: selectedModel,
        budgets: {
          actions: 40,
          minutes: 8,
          recoveries: 3,
        },
      })

      if (!result.ok) setError(result.message)
      else openAgent()
    } catch {
      setError('Could not start the research campaign.')
    } finally {
      setBusy(false)
    }
  }

  const visible = jobs.filter(job =>
    (filter === 'all' || job.status === filter) &&
    `${job.company} ${job.title} ${job.location}`
      .toLowerCase().includes(query.toLowerCase().trim())
  )

  const metrics = [
    { label: 'Tracked', value: jobs.length },
    { label: 'Prepared', value: jobs.filter(
      job => job.status === 'prepared').length },
    { label: 'Applied', value: jobs.filter(
      job => ['applied', 'interview', 'offer'].includes(job.status)
    ).length },
    { label: 'Interviews', value: jobs.filter(
      job => job.status === 'interview').length },
  ]

  return <main className="memory-page applications-page">
    <div className="memory-heading">
      <div>
        <h1><Briefcase size={24} /> Applications</h1>
        <p>Research, organize and track opportunities.</p>
      </div>
      <button className="memory-primary"
        disabled={busy}
        onClick={() => setForm({ ...empty })}>
        <Plus size={16} /> Add opportunity
      </button>
    </div>

    <div className="application-metrics">
      {metrics.map(item =>
        <article className="memory-card" key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </article>
      )}
    </div>

    {error && <p role="alert" className="memory-error">{error}</p>}

    <section className="memory-editor">
      <h2>Autonomous research</h2>

      <div className="application-fields">
        <label>Target position
          <input value={target} maxLength={300}
            onChange={e => setTarget(e.target.value)} />
        </label>
        <label>Location
          <input value={location} maxLength={200}
            onChange={e => setLocation(e.target.value)} />
        </label>
        <label>Start date
          <input value={start} maxLength={100}
            onChange={e => setStart(e.target.value)} />
        </label>
        <label>Duration
          <input value={duration} maxLength={100}
            onChange={e => setDuration(e.target.value)} />
        </label>
      </div>

      <label>AI model
        <select value={selectedModel}
          onChange={e => setModel(e.target.value)}>
          {account?.models.map(item =>
            <option key={item.slug} value={item.slug}>
              {item.displayName}
            </option>
          )}
        </select>
      </label>

      <label className="application-checkbox">
        <input type="checkbox" checked={useMemory}
          onChange={e => setUseMemory(e.target.checked)} />
        Share relevant saved profile information with the AI
      </label>

      {useMemory && <label>Include document
        <select value={document}
          onChange={e => setDocument(e.target.value)}>
          <option value="">Profile only</option>
          {documents.map(item =>
            <option key={item.id} value={item.name}>
              {item.name}
            </option>
          )}
        </select>
      </label>}

      <button className="memory-primary"
        disabled={busy || !account?.sharing || !selectedModel}
        onClick={() => void launchResearch()}>
        <Play size={16} /> Start autonomous research
      </button>

      <p className="memory-count">
        Research only. No application submissions or file uploads.
      </p>
    </section>

    <CampaignsPanel api={api} account={account} />

    {!!latest?.evidence.length && <section className="memory-editor">
      <h2>Latest verified research evidence</h2>

      {latest.evidence.map((item, index) =>
        <article className="memory-card" key={index}>
          <h3>{item.criterion}</h3>
          <p>{item.excerpt}</p>
          <p>{item.source}</p>
          <button disabled={busy} onClick={() => setForm({
            ...empty,
            url: item.source,
            notes: item.excerpt.slice(0, 12000),
          })}>Save as opportunity</button>
        </article>
      )}
    </section>}

    {form && <form className="memory-editor"
      onSubmit={e => {
        e.preventDefault()
        void save()
      }}>
      <h2>{form.id ? 'Edit application' : 'New opportunity'}</h2>

      <div className="application-fields">
        <label>Company
          <input required maxLength={200} value={form.company}
            onChange={e => setForm({
              ...form, company: e.target.value,
            })} />
        </label>
        <label>Position
          <input required maxLength={300} value={form.title}
            onChange={e => setForm({
              ...form, title: e.target.value,
            })} />
        </label>
        <label>Location
          <input maxLength={200} value={form.location}
            onChange={e => setForm({
              ...form, location: e.target.value,
            })} />
        </label>
        <label>Status
          <select value={form.status}
            onChange={e => setForm({
              ...form,
              status: e.target.value as ApplicationStatus,
            })}>
            {applicationStatuses.map(status =>
              <option key={status} value={status}>{status}</option>
            )}
          </select>
        </label>
      </div>

      <label>Direct job listing URL
        <input required type="url" maxLength={3000}
          value={form.url}
          onChange={e => setForm({
            ...form, url: e.target.value,
          })} />
      </label>

      <label>Notes and verified evidence
        <textarea maxLength={12000} value={form.notes}
          onChange={e => setForm({
            ...form, notes: e.target.value,
          })} />
      </label>

      <div className="memory-actions">
        <button type="button" disabled={busy}
          onClick={() => setForm(undefined)}>Cancel</button>
        <button className="memory-primary" disabled={busy}>
          Save opportunity
        </button>
      </div>
    </form>}

    {draftJob && <section className="memory-editor application-draft">
      <h2>Prepare application</h2>

      <p>{draftJob.title} · {draftJob.company}</p>

      <div className="application-fields">
        <label>Language
          <select value={draftLanguage} disabled={busy}
            onChange={e => setDraftLanguage(
              e.target.value as 'fr' | 'en'
            )}>
            <option value="fr">French</option>
            <option value="en">English</option>
          </select>
        </label>

        <label>CV or document
          <select value={draftDocument} disabled={busy}
            onChange={e => setDraftDocument(e.target.value)}>
            <option value="">Saved profile only</option>
            {documents.map(item =>
              <option key={item.id} value={item.name}>
                {item.name}
              </option>
            )}
          </select>
        </label>
      </div>

      <label className="application-checkbox">
        <input type="checkbox"
          checked={draftConsent}
          disabled={busy}
          onChange={e => setDraftConsent(e.target.checked)} />
        Share relevant saved facts and selected document
        excerpts with ChatGPT for this draft
      </label>

      <div className="memory-actions">
        <button disabled={busy}
          onClick={() => {
            setDraftJob(undefined)
            setDraft(undefined)
            setDraftConsent(false)
          }}>Close</button>

        <button className="memory-primary"
          disabled={busy || !draftConsent ||
            !selectedModel || !account?.sharing}
          onClick={() => void prepareApplication()}>
          {busy ? 'Preparing…' : 'Generate application'}
        </button>
      </div>

      {draft && <>
        {staleDraft && <p role="alert" className="memory-error">
          This opportunity changed after the draft was saved.
          Review the content before saving or using it.
        </p>}

        <p className="memory-count">
          {draftSavedAt
            ? 'Saved locally · ' +
              new Date(draftSavedAt).toLocaleString()
            : 'Unsaved changes'}
          {draftOrigin
            ? ' · ' + draftOrigin.language.toUpperCase()
            : ''}
        </p>

        <label>Motivation letter
          <textarea rows={16}
            disabled={busy}
            maxLength={4000}
            value={draft.letter}
            onChange={e => {
              setDraft({
                ...draft,
                letter: e.target.value,
              })
              setDraftSavedAt(undefined)
              setCopied(false)
            }} />
        </label>

        <h3>Relevant strengths</h3>

        <ul>
          {draft.strengths.map((item, index) =>
            <li key={index}>{item}</li>
          )}
        </ul>

        {!!draft.unknowns.length && <>
          <h3>Information to verify</h3>
          <ul>
            {draft.unknowns.map((item, index) =>
              <li key={index}>{item}</li>
            )}
          </ul>
        </>}

        <div className="memory-actions">
          <button className="memory-primary"
            disabled={busy || !draftOrigin}
            onClick={() => void persistDraft()}>
            Save draft locally
          </button>

          <button disabled={busy}
            onClick={() => void copyDraft()}>
            Copy letter
          </button>

          <button disabled={busy || !draftOrigin}
            onClick={() => void copyPackage()}>
            Copy full package
          </button>
        </div>

        {copied && <p className="memory-count">
          Copied to clipboard.
        </p>}

        <p className="memory-count">
          Review the draft for accuracy before using it.
          Nothing has been submitted.
        </p>
      </>}
    </section>}

    {formJob && <ApplicationFormPanel
      key={formJob.id}
      api={api}
      job={formJob}
      model={selectedModel}
      onClose={() => setFormJob(undefined)}
      onStarted={() => {
        setFormJob(undefined)
        openAgent()
      }}
    />}

    {submissionJob && <SubmissionPanel
      key={submissionJob.id}
      api={api}
      job={submissionJob}
      onClose={() => setSubmissionJob(undefined)}
      onSaved={() => {
        setSubmissionJob(undefined)
        void refresh()
      }}
    />}

    <div className="application-filters">
      <div className="memory-search">
        <Search size={16} />
        <input aria-label="Search applications"
          value={query} placeholder="Search opportunities..."
          onChange={e => setQuery(e.target.value)} />
      </div>

      <select aria-label="Filter by status" value={filter}
        onChange={e => setFilter(e.target.value)}>
        <option value="all">All statuses</option>
        {applicationStatuses.map(status =>
          <option key={status} value={status}>{status}</option>
        )}
      </select>
    </div>

    <p className="memory-count">{visible.length} opportunities</p>

    <div className="memory-grid">
      {visible.map(job =>
        <article className="memory-card" key={job.id}>
          <div className="memory-card-top">
            <span className="memory-category">{job.status}</span>
            <button aria-label="Edit application"
              disabled={busy}
              onClick={() => setForm({
                id: job.id,
                company: job.company,
                title: job.title,
                location: job.location,
                url: job.url,
                status: job.status,
                notes: job.notes,
              })}><Pencil size={15} /></button>
            <button aria-label="Delete application"
              disabled={busy}
              onClick={() => void remove(job.id)}>
              <Trash2 size={15} />
            </button>
          </div>
          <h3>{job.title}</h3>
          <p>{job.company} · {job.location}</p>
          <p>{job.url}</p>
          {job.notes && <p>{job.notes}</p>}

          {canRecordSubmission(job) &&
            <button disabled={busy}
              onClick={() => setSubmissionJob(job)}>
              Record submission
            </button>}

          <button disabled={busy}
            onClick={() => setFormJob(job)}>
            Fill application form
          </button>
          <button disabled={busy}
            onClick={() => void openDraft(job)}>
            Prepare application
          </button>
        </article>
      )}
    </div>

    {!visible.length && <div className="memory-empty">
      <Briefcase size={32} />
      <p>No matching opportunities.</p>
    </div>}
  </main>
}
