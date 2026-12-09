export interface ResearchEvidence {
  criterion: string
  excerpt: string
  source: string
}

export interface ResearchLead {
  url: string
  evidence: string[]
}

export function canonicalLeadURL(
  value: string,
): string | undefined {
  try {
    const url = new URL(value)

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.href.length > 3000
    ) return undefined

    const host = url.hostname.toLowerCase()

    if (
      !host.includes('.') ||
      host === 'localhost' ||
      /\.(local|lan|internal|home)$/i.test(host) ||
      /^[\d.]+$/.test(host)
    ) return undefined

    // Never save search engine result pages as jobs.
    if (
      /(^|\.)google\.[a-z.]+$/i.test(host) ||
      /(^|\.)bing\.com$/i.test(host) ||
      /(^|\.)duckduckgo\.com$/i.test(host) ||
      /(^|\.)search\.yahoo\.com$/i.test(host)
    ) return undefined

    for (const key of [...url.searchParams.keys()]) {
      if (
        /token|password|secret|credential|session|email/i.test(key)
      ) return undefined

      if (/^(utm_.+|fbclid|gclid|msclkid)$/i.test(key)) {
        url.searchParams.delete(key)
      }
    }

    if (!/^#(?:\/|!)/.test(url.hash)) {
      url.hash = ''
    }

    url.searchParams.sort()

    // A homepage is not a sufficiently specific lead.
    if (
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    ) return undefined

    return url.href
  } catch {
    return undefined
  }
}

function cleanEvidence(value: string) {
  return value
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
      '[email omitted]',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
}

export function collectResearchLeads(
  evidence: readonly ResearchEvidence[],
): ResearchLead[] {
  const sources = new Map<string, Set<string>>()

  for (const item of evidence.slice(0, 100)) {
    const url = canonicalLeadURL(item.source)

    if (!url) continue

    const excerpt = cleanEvidence(item.excerpt)

    if (excerpt.length < 8) continue

    const existing = sources.get(url) ??
      new Set<string>()

    if (existing.size < 8) {
      existing.add(excerpt)
    }

    sources.set(url, existing)
  }

  return [...sources.entries()]
    .slice(0, 30)
    .map(([url, items]) => ({
      url,
      evidence: [...items],
    }))
}
