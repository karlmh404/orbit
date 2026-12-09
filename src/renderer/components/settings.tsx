import { useState } from 'react'
import type { ReactNode } from 'react'
import { Globe2, ShieldCheck } from 'lucide-react'
import type { BrowserControl, BrowserState, SearchEngine } from '../../shared/browser'
import { engineLabels } from './browser'

export function Settings({ browser, control, notice, children }: {
  browser?: BrowserState; control: (command: BrowserControl) => Promise<boolean>; notice?: string; children: ReactNode
}) {
  const [confirm, setConfirm] = useState(false)
  const [cleared, setCleared] = useState(false)
  return <main className="settings-view">
    <div className="settings-inner">
      <header className="section-heading"><h1>Settings</h1></header>
      {children}
      <section className="settings-card" aria-label="Browser preferences">
        <h2><Globe2 size={20} /> Browser</h2>
        <label className="setting-row">
          <span><strong>Search engine</strong><small>Used by the address bar and new tab search.</small></span>
          <select aria-label="Search engine" value={browser?.engine ?? 'duckduckgo'} disabled={!browser || browser.clearing || browser.agentLocked}
            onChange={(event) => void control({ action: 'engine', engine: event.target.value as SearchEngine })}>
            {Object.entries(engineLabels).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select>
        </label>
        <div className="setting-row">
          <span><strong>Website data</strong><small>Clear cookies, cache and storage for the integrated browser.</small></span>
          <button className="secondary" disabled={!browser || browser.clearing || browser.agentLocked} onClick={() => { setConfirm(true); setCleared(false) }}>Clear browser data</button>
        </div>
        {confirm && <div className="clear-confirm" role="group" aria-label="Confirm clearing browser data">
          <p>All tabs will close and websites will sign out. Saved downloads and your ChatGPT connection are kept.</p>
          <div className="actions">
            <button className="secondary" disabled={browser?.clearing} onClick={() => setConfirm(false)}>Cancel</button>
            <button className="danger" disabled={browser?.clearing} onClick={async () => {
              if (await control({ action: 'clear' })) { setConfirm(false); setCleared(true) }
            }}>{browser?.clearing ? 'Clearing…' : 'Clear website data'}</button>
          </div>
        </div>}
        {notice && <p className="alert" role="status">{notice}</p>}
        {cleared && <p className="security" role="status"><ShieldCheck size={16} /> Website data cleared.</p>}
      </section>
    </div>
  </main>
}
