import { useEffect, useState } from 'react'
import { CampaignLeads } from './campaign-leads'

import {
  CalendarClock,
  Plus,
  Pencil,
  Trash2,
  History,
  RefreshCw,
} from 'lucide-react'

import type {
  AccountState,
  OrbitAPI,
} from '../../shared/orbit'

import {
  campaignIntervals,
  type Campaign,
  type CampaignInput,
  type CampaignRun,
  type SchedulerState,
} from '../../shared/scheduler'

function emptyCampaign(model: string): CampaignInput {
  return {
    name: '',
    target: '',
    location: '',
    startDate: '',
    duration: '',
    model,
    interval: 'daily',

    // Explicitly enable scheduling after configuration.
    enabled: false,
    retryInterruptedResearch: false,

    actions: 40,
    minutes: 8,
  }
}

function editCampaign(
  campaign: Campaign,
): CampaignInput {
  return {
    id: campaign.id,
    name: campaign.name,
    target: campaign.target,
    location: campaign.location,
    startDate: campaign.startDate,
    duration: campaign.duration,
    model: campaign.model,
    interval: campaign.interval,
    enabled: campaign.enabled,
    retryInterruptedResearch:
      campaign.retryInterruptedResearch ?? false,
    actions: campaign.actions,
    minutes: campaign.minutes,
  }
}

function formatDate(value?: number) {
  if (value === undefined) return 'Never'

  return new Date(value).toLocaleString()
}

export function CampaignsPanel({
  api,
  account,
}: {
  api: OrbitAPI
  account?: AccountState
}) {
  const [state, setState] = useState<SchedulerState>({
    campaigns: [],
    active: null,
  })

  const [expanded, setExpanded] = useState(false)

  const [form, setForm] =
    useState<CampaignInput>()

  const [historyId, setHistoryId] =
    useState<string>()

  const [history, setHistory] =
    useState<CampaignRun[]>([])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [consent, setConsent] = useState(false)

  async function refresh() {
    try {
      const result = await api.scheduler.state()

      if (result.ok) setState(result.value)
      else setError(result.message)
    } catch {
      setError('Campaign storage is unavailable.')
    }
  }

  useEffect(() => {
    if (!expanded) return

    let active = true
    let refreshing = false

    async function poll() {
      if (!active || refreshing) return

      refreshing = true

      try {
        const result = await api.scheduler.state()

        if (!active) return

        if (result.ok) {
          setState(result.value)
        } else {
          setError(result.message)
        }

        if (historyId) {
          const records =
            await api.scheduler.history(historyId)

          if (active && records.ok) {
            setHistory(records.value)
          }
        }
      } catch {
        if (active) {
          setError('Could not refresh campaign state.')
        }
      } finally {
        refreshing = false
      }
    }

    void poll()

    const timer = setInterval(
      () => void poll(),
      15_000,
    )

    return () => {
      active = false
      clearInterval(timer)
    }
  }, [api, expanded, historyId])

  function update(
    values: Partial<CampaignInput>,
  ) {
    setForm(previous => previous
      ? { ...previous, ...values }
      : previous
    )

    setConsent(false)
  }

  async function save() {
    if (!form) return
    if (form.enabled && !consent) return

    setBusy(true)
    setError('')

    try {
      const result = await api.scheduler.save(form)

      if (!result.ok) {
        setError(result.message)
        return
      }

      setForm(undefined)
      setConsent(false)

      await refresh()
    } catch {
      setError('Could not save this campaign.')
    } finally {
      setBusy(false)
    }
  }

  async function runNow(campaign: Campaign) {
    if (!window.confirm(
      'Run this research campaign now using its configured ChatGPT model and budget?'
    )) return

    setBusy(true)
    setError('')

    try {
      const result =
        await api.scheduler.runNow(campaign.id)

      if (!result.ok) {
        setError(result.message)
      } else if (!result.value) {
        setError(
          'Could not start. Enable the campaign, connect ChatGPT and finish any active task.'
        )
      }

      await refresh()
    } catch {
      setError('Could not start the campaign.')
    } finally {
      setBusy(false)
    }
  }

  async function stopCampaign(campaign: Campaign) {
    setBusy(true)
    setError('')

    try {
      const result =
        await api.scheduler.stop(campaign.id)

      if (!result.ok) {
        setError(result.message)
      } else if (!result.value) {
        setError('No matching active execution.')
      }

      await refresh()
    } catch {
      setError('Could not stop the campaign.')
    } finally {
      setBusy(false)
    }
  }

  async function toggle(campaign: Campaign) {
    const enabled = !campaign.enabled

    if (enabled && !window.confirm(
      'Enable recurring research? Orbit will use your selected ChatGPT model automatically while the application is open.'
    )) return

    setBusy(true)
    setError('')

    try {
      const result =
        await api.scheduler.setEnabled({
          id: campaign.id,
          enabled,
        })

      if (!result.ok) setError(result.message)
      else await refresh()
    } catch {
      setError('Could not update campaign scheduling.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(campaign: Campaign) {
    if (!window.confirm(
      `Delete "${campaign.name}" and its execution history?`
    )) return

    setBusy(true)
    setError('')

    try {
      const result =
        await api.scheduler.remove(campaign.id)

      if (!result.ok) {
        setError(result.message)
      } else if (!result.value) {
        setError('An active campaign cannot be deleted.')
      } else {
        if (historyId === campaign.id) {
          setHistoryId(undefined)
          setHistory([])
        }

        if (form?.id === campaign.id) {
          setForm(undefined)
        }

        await refresh()
      }
    } catch {
      setError('Could not delete the campaign.')
    } finally {
      setBusy(false)
    }
  }

  const enabledCount = state.campaigns.filter(
    item => item.enabled
  ).length

  const models = account?.models ?? []

  return <section className="memory-editor campaign-panel">

    <div className="campaign-heading">
      <h2>
        <CalendarClock size={20} />
        Automations
      </h2>

      <button
        aria-expanded={expanded}
        disabled={busy}
        onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Collapse' : 'Manage campaigns'}
      </button>
    </div>

    {!expanded && <p className="memory-count">
      Configure recurring autonomous research campaigns.
    </p>}

    {expanded && <>

      <p className="memory-count">
        Campaigns run only while Orbit is open.
        Scheduled tasks use read-only research and never
        submit applications or upload documents.
      </p>

      <div className="campaign-metrics">
        <article className="memory-card">
          <span>Campaigns</span>
          <strong>{state.campaigns.length}</strong>
        </article>

        <article className="memory-card">
          <span>Enabled</span>
          <strong>{enabledCount}</strong>
        </article>

        <article className="memory-card">
          <span>Running</span>
          <strong>{state.active ? 1 : 0}</strong>
        </article>
      </div>

      {error && <p
        role="alert"
        className="memory-error">
        {error}
      </p>}

      <div className="memory-actions">
        <button
          className="memory-primary"
          disabled={busy}
          onClick={() => {
            setForm(
              emptyCampaign(models[0]?.slug ?? '')
            )
            setConsent(false)
            setError('')
          }}>
          <Plus size={16} />
          New campaign
        </button>

        <button
          disabled={busy}
          onClick={() => void refresh()}>
          <RefreshCw size={15} />
          Refresh
        </button>
      </div>

      {form && <form
        className="memory-editor campaign-editor"
        onSubmit={event => {
          event.preventDefault()
          void save()
        }}>

        <h3>
          {form.id ? 'Edit campaign' : 'New campaign'}
        </h3>

        <fieldset disabled={busy}>

          <label>Campaign name
            <input
              required
              maxLength={120}
              value={form.name}
              onChange={event =>
                update({ name: event.target.value })
              }
            />
          </label>

          <div className="application-fields">

            <label>Target position
              <input
                required
                maxLength={300}
                value={form.target}
                placeholder="Software engineering internship"
                onChange={event =>
                  update({ target: event.target.value })
                }
              />
            </label>

            <label>Location
              <input
                required
                maxLength={200}
                value={form.location}
                placeholder="Paris / Île-de-France"
                onChange={event =>
                  update({ location: event.target.value })
                }
              />
            </label>

            <label>Preferred start date
              <input
                maxLength={100}
                value={form.startDate}
                onChange={event =>
                  update({ startDate: event.target.value })
                }
              />
            </label>

            <label>Duration
              <input
                maxLength={100}
                value={form.duration}
                onChange={event =>
                  update({ duration: event.target.value })
                }
              />
            </label>

            <label>Frequency
              <select
                value={form.interval}
                onChange={event =>
                  update({
                    interval: event.target.value as CampaignInput['interval'],
                  })
                }>
                {campaignIntervals.map(interval =>
                  <option
                    key={interval}
                    value={interval}>
                    {interval}
                  </option>
                )}
              </select>
            </label>

            <label>ChatGPT model
              <select
                required
                value={form.model}
                onChange={event =>
                  update({ model: event.target.value })
                }>
                <option value="">
                  Select a model
                </option>

                {form.model &&
                  !models.some(
                    model => model.slug === form.model
                  ) &&
                  <option value={form.model}>
                    {form.model} (unavailable)
                  </option>}

                {models.map(model =>
                  <option
                    key={model.slug}
                    value={model.slug}>
                    {model.displayName}
                  </option>
                )}
              </select>
            </label>

            <label>Maximum actions
              <input
                type="number"
                required
                min={10}
                max={60}
                value={form.actions}
                onChange={event =>
                  update({
                    actions: Number(event.target.value),
                  })
                }
              />
            </label>

            <label>Maximum minutes
              <input
                type="number"
                required
                min={1}
                max={15}
                value={form.minutes}
                onChange={event =>
                  update({
                    minutes: Number(event.target.value),
                  })
                }
              />
            </label>

          </div>

          <label className="application-checkbox">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={event =>
                update({ enabled: event.target.checked })
              }
            />
            Enable recurring research
          </label>

          <label className="application-checkbox">
            <input
              type="checkbox"
              checked={
                form.retryInterruptedResearch ?? false
              }
              onChange={event => update({
                retryInterruptedResearch:
                  event.target.checked,
              })}
            />
            Recover interrupted research
          </label>

          <small style={{
            opacity: 0.72,
            lineHeight: 1.5,
          }}>
            Restart interrupted read-only research
            after reopening Orbit. Up to two recovery
            attempts per scheduled execution.
            Cancelled tasks are not retried.
          </small>

          {form.enabled &&
            <label className="application-checkbox">
              <input
                type="checkbox"
                checked={consent}
                onChange={event =>
                  setConsent(event.target.checked)
                }
              />
              I authorize recurring research using my
              selected ChatGPT model and execution budget.
            </label>}

        </fieldset>

        <div className="memory-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setForm(undefined)
              setConsent(false)
            }}>
            Cancel
          </button>

          <button
            className="memory-primary"
            disabled={
              busy ||
              !form.model ||
              (form.enabled && !consent)
            }>
            Save campaign
          </button>
        </div>

      </form>}

      {state.campaigns.map(campaign => {
        const running =
          state.active?.campaignId === campaign.id

        const modelAvailable = models.some(
          model => model.slug === campaign.model
        )

        return <article
          className="memory-card campaign-card"
          key={campaign.id}>

          <div className="campaign-heading">
            <h3>{campaign.name}</h3>

            <span className="memory-category">
              {running
                ? 'Running'
                : campaign.enabled
                  ? 'Enabled'
                  : 'Disabled'}
            </span>
          </div>

          <p>
            {campaign.target} · {campaign.location}
          </p>

          <div className="campaign-details">
            <span>Frequency</span>
            <strong>{campaign.interval}</strong>

            <span>Budget</span>
            <strong>
              {campaign.actions} actions ·
              {' '}{campaign.minutes} min
            </strong>

            <span>Next regular execution</span>
            <strong>
              {campaign.enabled
                ? formatDate(campaign.nextRunAt)
                : 'Disabled'}
            </strong>

            <span>Crash recovery</span>
            <strong>
              {!campaign.retryInterruptedResearch
                ? 'Off'
                : 'Enabled'}
            </strong>

            {campaign.enabled &&
              campaign.retryAt !== undefined && <>
                <span>Next recovery attempt</span>
                <strong>
                  {formatDate(campaign.retryAt)}
                  {' '}({campaign.retryAttempts ?? 1}/2)
                </strong>
              </>}

            <span>Last execution</span>
            <strong>
              {formatDate(campaign.lastRunAt)}
            </strong>
          </div>

          {campaign.enabled &&
            (!account?.sharing || !modelAvailable) &&
            <p className="memory-count">
              Waiting for ChatGPT connection or model availability.
            </p>}

          <div className="memory-actions">

            {running
              ? <button disabled={busy}
                  onClick={() =>
                    void stopCampaign(campaign)
                  }>
                  Stop
                </button>
              : <button
                  className="memory-primary"
                  disabled={
                    busy ||
                    !!state.active ||
                    !campaign.enabled ||
                    !account?.sharing ||
                    !modelAvailable
                  }
                  onClick={() =>
                    void runNow(campaign)
                  }>
                  Run now
                </button>}

            <button
              disabled={busy || running}
              onClick={() => {
                setForm(editCampaign(campaign))
                setConsent(false)
              }}>
              <Pencil size={14} /> Edit
            </button>

            <button
              disabled={busy}
              onClick={() => void toggle(campaign)}>
              {campaign.enabled ? 'Disable' : 'Enable'}
            </button>

            <button
              disabled={busy}
              onClick={() => {
                setHistory([])
                setHistoryId(previous =>
                  previous === campaign.id
                    ? undefined
                    : campaign.id
                )
              }}>
              <History size={14} /> History
            </button>

            <button
              disabled={busy || running}
              onClick={() => void remove(campaign)}>
              <Trash2 size={14} /> Delete
            </button>

          </div>

          {historyId === campaign.id &&
            <div className="campaign-history">

              <h3>Execution history</h3>

              {!history.length &&
                <p>No recorded executions.</p>}

              {history.map(run =>
                <article key={run.id}>
                  <div className="campaign-heading">
                    <strong>{run.status}</strong>
                    <span>
                      {formatDate(run.startedAt)}
                    </span>
                  </div>

                  {run.result && <p>{run.result}</p>}
                </article>
              )}

            </div>}

        </article>
      })}

      <CampaignLeads api={api} />

      {!state.campaigns.length && !form &&
        <div className="memory-empty">
          <CalendarClock size={30} />
          <p>No research campaigns configured.</p>
        </div>}

    </>}

  </section>
}
