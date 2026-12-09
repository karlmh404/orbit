import { useEffect, useState } from 'react'
import { FileText, Upload, Trash2, Eye, X } from 'lucide-react'
import type {
  DocumentAPI, MemoryDocument
} from '../../shared/memory'

export function DocumentPanel({ api }: { api: DocumentAPI }) {
  const [documents, setDocuments] = useState<MemoryDocument[]>([])
  const [preview, setPreview] = useState<{
    name: string; text: string
  }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function refresh() {
    try {
      const result = await api.list()
      if (result.ok) setDocuments(result.value)
      else setError(result.message)
    } catch {
      setError('Document storage is unavailable.')
    }
  }

  useEffect(() => { void refresh() }, [api])

  async function importDocument() {
    setBusy(true)
    setError('')

    try {
      const result = await api.importFile()
      if (!result.ok) setError(result.message)
      else await refresh()
    } catch {
      setError('Could not import document.')
    } finally {
      setBusy(false)
    }
  }

  async function inspect(document: MemoryDocument) {
    setBusy(true)
    setError('')

    try {
      const result = await api.read(document.id)
      if (result.ok) {
        setPreview({ name: document.name, text: result.value })
      } else setError(result.message)
    } catch {
      setError('Could not read document.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(document: MemoryDocument) {
    if (!window.confirm('Delete this document from Orbit?')) return

    setBusy(true)
    setError('')

    try {
      const result = await api.remove(document.id)
      if (!result.ok) setError(result.message)
      else {
        setPreview(undefined)
        await refresh()
      }
    } catch {
      setError('Could not delete document.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="documents-panel">
    <div className="memory-heading">
      <div>
        <h1><FileText size={24} /> Documents</h1>
        <p>Private local documents and extracted knowledge.</p>
      </div>
      <button className="memory-primary"
        disabled={busy} onClick={() => void importDocument()}>
        <Upload size={16} />
        {busy ? 'Working...' : 'Import document'}
      </button>
    </div>

    <p className="memory-count">
      PDF, TXT and Markdown · Up to 20 MB per file
    </p>

    {error && <p role="alert" className="memory-error">{error}</p>}

    {!documents.length && <div className="memory-empty">
      <FileText size={32} />
      <p>No documents imported yet.</p>
    </div>}

    <div className="document-list">
      {documents.map(document =>
        <article className="document-row" key={document.id}>
          <div className="document-icon">
            <FileText size={22} />
          </div>
          <div className="document-info">
            <strong>{document.name}</strong>
            <span>
              {document.format.toUpperCase()} ·{' '}
              {Math.ceil(document.size / 1024)} KB ·{' '}
              {document.characters.toLocaleString()} characters
            </span>
          </div>
          <button aria-label={`Read ${document.name}`}
            disabled={busy}
            onClick={() => void inspect(document)}>
            <Eye size={16} />
          </button>
          <button aria-label={`Delete ${document.name}`}
            disabled={busy}
            onClick={() => void remove(document)}>
            <Trash2 size={16} />
          </button>
        </article>
      )}
    </div>

    {preview && <article className="document-preview">
      <div className="memory-heading">
        <h2>{preview.name}</h2>
        <button aria-label="Close preview"
          onClick={() => setPreview(undefined)}>
          <X size={17} />
        </button>
      </div>
      <pre>{preview.text}</pre>
    </article>}
  </section>
}
