import {
  fetchPublicHTML,
  publicSourceURL,
} from './network'

import {
  extractPublicDocument,
  type PublicDocument,
} from './extract'

export const MAX_SOURCES = 6
export const MAX_PARALLEL_READS = 3

export type SourceResult =
  | {
    url: string
    status: 'read'
    document: PublicDocument
  }
  | {
    url: string
    status: 'fallback' | 'duplicate'
  }

interface ReadOptions {
  urls: readonly string[]
  allowedHosts: readonly string[]
  query: string
  signal: AbortSignal
}

type SourceFetcher = typeof fetchPublicHTML

export async function readPublicSources(
  options: ReadOptions,
  fetcher: SourceFetcher = fetchPublicHTML,
): Promise<SourceResult[]> {
  const {
    urls, allowedHosts, query, signal,
  } = options

  signal.throwIfAborted()

  const unique = new Set<string>()

  for (const raw of urls.slice(0, 100)) {
    const url = publicSourceURL(
      raw, allowedHosts,
    )

    if (url) unique.add(url.href)

    if (unique.size >= MAX_SOURCES) break
  }

  const sources = [...unique]

  const results: SourceResult[] = new Array(
    sources.length,
  )

  let next = 0

  async function worker() {
    while (next < sources.length) {
      signal.throwIfAborted()

      const index = next++
      const url = sources[index]

      try {
        const html = await fetcher(
          url, allowedHosts, signal,
        )

        signal.throwIfAborted()

        const document = extractPublicDocument(
          html, url, query,
        )

        results[index] = document
          ? { url, status: 'read', document }
          : { url, status: 'fallback' }

      } catch {
        signal.throwIfAborted()

        // Network errors, protected pages and
        // unsupported documents are not evidence.
        results[index] = {
          url,
          status: 'fallback',
        }
      }
    }
  }

  await Promise.all(
    Array.from({
      length: Math.min(
        MAX_PARALLEL_READS,
        sources.length,
      ),
    }, () => worker())
  )

  signal.throwIfAborted()

  // Deduplicate in the original candidate order,
  // independent of network completion order.
  const hashes = new Set<string>()

  return results.map(result => {
    if (result.status !== 'read') return result

    const hash = result.document.contentHash

    if (hashes.has(hash)) {
      return {
        url: result.url,
        status: 'duplicate',
      }
    }

    hashes.add(hash)

    return result
  })
}
