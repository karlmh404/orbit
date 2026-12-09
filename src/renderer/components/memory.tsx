import { useEffect, useState } from 'react'
import { DocumentPanel } from './documents'
import { BookOpen, Plus, Search, Pencil, Trash2 } from 'lucide-react'
import { memoryCategories } from '../../shared/memory'
import type {
  MemoryAPI, MemoryFact, MemoryInput, MemoryCategory
} from '../../shared/memory'

const empty: MemoryInput = {
  category: 'general',
  key: '',
  value: '',
}

export function MemoryPanel({ api }: { api: MemoryAPI }) {
  const [documentMode, setDocumentMode] = useState(false)
  const [facts, setFacts] = useState<MemoryFact[]>([])
  const [form, setForm] = useState<MemoryInput>({ ...empty })
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)

  async function refresh() {
    try {
      const result = await api.list()
      if (result.ok) setFacts(result.value)
      else setError(result.message)
    } catch {
      setError('Memory storage is unavailable.')
    }
  }

  useEffect(() => { void refresh() }, [api])

  async function save() {
    setBusy(true)
    setError('')
    try {
      const result = await api.save(form)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setForm({ ...empty })
      setEditing(false)
      await refresh()
    } catch {
      setError('Could not save memory.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    if (!window.confirm('Delete this saved memory?')) return
    setBusy(true)
    setError('')
    try {
      const result = await api.remove(id)
      if (!result.ok) {
        setError(result.message)
        return
      }
      if (form.id === id) {
        setForm({ ...empty })
        setEditing(false)
      }
      await refresh()
    } catch {
      setError('Could not delete memory.')
    } finally {
      setBusy(false)
    }
  }

  const visible = facts.filter(fact =>
    `${fact.category} ${fact.key} ${fact.value}`
      .toLowerCase().includes(query.toLowerCase().trim())
  )

  if (documentMode) return <main className="memory-page">
    <nav className="memory-navigation">
      <button onClick={() => setDocumentMode(false)}>Personal knowledge</button>
      <button className="memory-primary" aria-current="page">Documents</button>
    </nav>
    <DocumentPanel api={api.documents} />
  </main>

  return <main className="memory-page">
    <nav className="memory-navigation">
      <button className="memory-primary" aria-current="page">Personal knowledge</button>
      <button onClick={() => setDocumentMode(true)}>Documents</button>
    </nav>
    <div className="memory-heading">
      <div>
        <h1><BookOpen size={24} /> Memory</h1>
        <p>Manage your local knowledge and personal context.</p>
        <p>Use [memory] at the start of an Agent task to share relevant profile context with the AI.</p>
        <p>Use [memory:filename.pdf] to include a selected document.</p>
      </div>
      <button className="memory-primary" disabled={busy}
        onClick={() => {
          setForm({ ...empty })
          setEditing(true)
        }}>
        <Plus size={16} /> Add memory
      </button>
    </div>

    <div className="memory-search">
      <Search size={18} />
      <input aria-label="Search memory"
        placeholder="Search saved knowledge..."
        value={query} onChange={e => setQuery(e.target.value)} />
    </div>

    {error && <p role="alert" className="memory-error">{error}</p>}

    {editing && <form className="memory-editor"
      onSubmit={e => { e.preventDefault(); void save() }}>
      <h2>{form.id ? 'Edit memory' : 'New memory'}</h2>

      <label>Category
        <select value={form.category} onChange={e =>
          setForm({ ...form, category: e.target.value as MemoryCategory })
        }>
          {memoryCategories.map(category =>
            <option key={category} value={category}>{category}</option>
          )}
        </select>
      </label>

      <label>Title
        <input required maxLength={120} value={form.key}
          placeholder="e.g. Current degree"
          onChange={e => setForm({ ...form, key: e.target.value })} />
      </label>

      <label>Information
        <textarea required maxLength={8000} value={form.value}
          placeholder="Enter a verified fact or preference..."
          onChange={e => setForm({ ...form, value: e.target.value })} />
      </label>

      <div className="memory-actions">
        <button type="button" disabled={busy} onClick={() => {
          setEditing(false)
          setForm({ ...empty })
        }}>Cancel</button>
        <button type="submit" className="memory-primary"
          disabled={busy || !form.key.trim() || !form.value.trim()}>
          Save memory
        </button>
      </div>
    </form>}

    <p className="memory-count">{visible.length} saved memories</p>

    {!visible.length && <div className="memory-empty">
      <BookOpen size={30} />
      <p>{query ? 'No matching memories.' : 'Your memory is empty.'}</p>
    </div>}

    <div className="memory-grid">
      {visible.map(fact => <article className="memory-card" key={fact.id}>
        <div className="memory-card-top">
          <span className="memory-category">{fact.category}</span>
          <button type="button" aria-label="Edit memory"
            disabled={busy} onClick={() => {
              setForm({
                id: fact.id, category: fact.category,
                key: fact.key, value: fact.value,
              })
              setEditing(true)
            }}><Pencil size={15} /></button>
          <button type="button" aria-label="Delete memory"
            disabled={busy} onClick={() => void remove(fact.id)}>
            <Trash2 size={15} />
          </button>
        </div>
        <h3>{fact.key}</h3>
        <p>{fact.value}</p>
      </article>)}
    </div>
  </main>
}
