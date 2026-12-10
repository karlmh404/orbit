import { useState } from 'react'
import { Zap, ShieldCheck } from 'lucide-react'
import type {
  GroqAPI, GroqState,
} from '../../shared/providers'

export function ProviderSettings({
  api, state, update, locked,
  label = 'GroqCloud',
  placeholder = 'gsk_...',
}: {
  label?: string
  placeholder?: string
  api: GroqAPI
  state?: GroqState
  update(state: GroqState): void
  locked: boolean
}) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function perform(
    action: () => Promise<GroqState>,
  ) {
    setBusy(true)
    setError('')

    try {
      update(await action())
    } catch {
      setError('Could not reach the provider service.')
    } finally {
      setKey('')
      setBusy(false)
    }
  }

  return <section className="settings-card provider-card">
    <h2><Zap size={20} /> AI providers</h2>

    <div className="provider-title">
      <strong>{label}</strong>
      <span className="memory-category">
        {state?.models.length
          ? 'Connected'
          : 'Not connected'}
      </span>
    </div>

    <p>
      Independent inference for public browser tasks.
      Uses your own provider API allowance.
    </p>

    {state?.issue && <p className="alert">{state.issue}</p>}
    {error && <p className="alert">{error}</p>}

    <form className="provider-form"
      onSubmit={event => {
        event.preventDefault()
        void perform(() => api.connect(key))
      }}>
      <label>{label} API key
        <input
          type="password"
          autoComplete="off"
          maxLength={512}
          spellCheck={false}
          placeholder={placeholder}
          value={key}
          disabled={busy || locked}
          onChange={event => setKey(event.target.value)}
        />
      </label>

      <button className="send"
        disabled={busy || locked || !key.trim()}>
        {busy ? 'Connecting...' : `Connect ${label}`}
      </button>
    </form>

    {!!state?.models.length &&
      <div className="provider-models">
        {state.models.map(model =>
          <span key={model.slug}>
            {model.displayName}
          </span>
        )}
      </div>}

    {state?.configured &&
      <div className="actions">
        <button className="secondary"
          disabled={busy || locked}
          onClick={() => void perform(api.refresh)}>
          Refresh models
        </button>
        <button className="secondary"
          disabled={busy || locked}
          onClick={() => void perform(api.disconnect)}>
          Disconnect
        </button>
      </div>}

    <p className="security">
      <ShieldCheck size={16} />
      API credentials use OS-backed encryption.
    </p>

    <small>
      {label} receives the task objective and browser
      observations. Use public pages only.
      Do not include private documents or personal
      information in external provider tasks.
    </small>
  </section>
}
