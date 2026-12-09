import { useEffect, useState } from 'react'

import {
  Bookmark,
  RefreshCw,
  ExternalLink,
} from 'lucide-react'

import type { OrbitAPI } from '../../shared/orbit'
import type { CampaignLead } from '../../shared/scheduler'

export function CampaignLeads({
  api,
}: {
  api: OrbitAPI
}) {
  const [leads, setLeads] =
    useState<CampaignLead[]>([])

  const [selected, setSelected] =
    useState<CampaignLead>()

  const [company, setCompany] = useState('')
  const [title, setTitle] = useState('')
  const [location, setLocation] = useState('')

  const [filter, setFilter] =
    useState<'new' | 'all'>('new')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function refresh() {
    try {
      const result = await api.scheduler.leads()

      if (result.ok) setLeads(result.value)
      else setMessage(result.message)
    } catch {
      setMessage('Could not load campaign leads.')
    }
  }

  useEffect(() => {
    void refresh()
  }, [api])

  async function open(lead: CampaignLead) {
    setBusy(true)
    setMessage('')

    try {
      const browser = await api.browser.state()

      if (browser.agentLocked) {
        setMessage(
          'Finish the active browser task first.'
        )
        return
      }

      const result = await api.browser.execute({
        name: 'browser.open_tab',
        args: {
          url: lead.url,
          activate: true,
        },
      })

      if (!result.ok) {
        setMessage(result.error.message)
      } else {
        setMessage(
          'Source opened in the browser workspace.'
        )
      }
    } catch {
      setMessage('Could not open this source.')
    } finally {
      setBusy(false)
    }
  }

  async function dismiss(lead: CampaignLead) {
    setBusy(true)

    try {
      const result =
        await api.scheduler.reviewLead({
          id: lead.id,
          status: 'dismissed',
        })

      if (result.ok) await refresh()
      else setMessage(result.message)
    } catch {
      setMessage('Could not dismiss this lead.')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (
      !selected ||
      !company.trim() ||
      !title.trim()
    ) return

    setBusy(true)
    setMessage('')

    try {
      const result =
        await api.applications.save({
          company: company.trim(),
          title: title.trim(),
          location: location.trim(),
          url: selected.url,
          notes: selected.evidence
            .join('\n\n')
            .slice(0, 12000),
          status: 'found',
        })

      if (!result.ok) {
        setMessage(result.message)
        return
      }

      const reviewed =
        await api.scheduler.reviewLead({
          id: selected.id,
          status: 'reviewed',
        })

      setSelected(undefined)

      setMessage(
        reviewed.ok && reviewed.value
          ? 'Opportunity saved in Applications.'
          : 'Opportunity saved, but the lead status could not be updated.'
      )

      await refresh()
    } catch {
      setMessage('Could not save this opportunity.')
    } finally {
      setBusy(false)
    }
  }

  const visible = leads.filter(item =>
    filter === 'all' || item.status === 'new'
  )

  return <section className="campaign-leads">

    <div className="campaign-heading">
      <h3>
        <Bookmark size={18} />
        {' '}Discovered opportunities
      </h3>

      <button disabled={busy}
        onClick={() => void refresh()}>
        <RefreshCw size={14} /> Refresh
      </button>
    </div>

    <p className="memory-count">
      Automatically collected research sources.
      Review the original listing before saving.
      These leads are not confirmed job applications.
    </p>

    <select value={filter}
      onChange={event => setFilter(
        event.target.value as 'new' | 'all'
      )}>
      <option value="new">
        New leads only
      </option>
      <option value="all">
        All leads
      </option>
    </select>

    {message && <p role="status">{message}</p>}

    {selected && <form
      className="memory-editor"
      onSubmit={event => {
        event.preventDefault()
        void save()
      }}>

      <h3>Save opportunity</h3>

      <p>{selected.url}</p>

      <label>Company
        <input required
          maxLength={200}
          disabled={busy}
          value={company}
          onChange={event =>
            setCompany(event.target.value)
          }
        />
      </label>

      <label>Position
        <input required
          maxLength={300}
          disabled={busy}
          value={title}
          onChange={event =>
            setTitle(event.target.value)
          }
        />
      </label>

      <label>Location
        <input
          maxLength={200}
          disabled={busy}
          value={location}
          onChange={event =>
            setLocation(event.target.value)
          }
        />
      </label>

      <div className="memory-actions">
        <button type="button" disabled={busy}
          onClick={() => setSelected(undefined)}>
          Cancel
        </button>

        <button className="memory-primary"
          disabled={busy}>
          Save to Applications
        </button>
      </div>
    </form>}

    {!visible.length &&
      <p>No matching research leads.</p>}

    {visible.map(lead =>
      <article
        className="memory-card campaign-lead"
        key={lead.id}>

        <div className="campaign-heading">
          <strong>
            {new URL(lead.url).hostname}
          </strong>

          <span className="memory-category">
            {lead.status}
          </span>
        </div>

        <p className="campaign-lead-url">
          {lead.url}
        </p>

        {lead.evidence.map((excerpt, index) =>
          <p key={index}>{excerpt}</p>
        )}

        <p className="memory-count">
          {new Date(
            lead.discoveredAt
          ).toLocaleString()}
        </p>

        <div className="memory-actions">

          <button disabled={busy}
            onClick={() => void open(lead)}>
            <ExternalLink size={14} />
            Open source
          </button>

          {lead.status === 'new' && <>

            <button disabled={busy}
              onClick={() => {
                setSelected(lead)
                setCompany('')
                setTitle('')
                setLocation('')
                setMessage('')
              }}>
              Save opportunity
            </button>

            <button disabled={busy}
              onClick={() => void dismiss(lead)}>
              Dismiss
            </button>

          </>}

        </div>

      </article>
    )}

  </section>
}
