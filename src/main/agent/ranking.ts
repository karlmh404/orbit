export interface ResearchLink {
  url: string
  title?: string
  snippet?: string
}

export interface RankedLink extends ResearchLink {
  score: number
  canonical: string
}

const stopWords = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'to',
  'in', 'on', 'of', 'with', 'find', 'search',
  'me', 'my', 'about', 'please', 'from',
  'les', 'des', 'une', 'un', 'dans', 'pour',
  'avec', 'sur', 'de', 'du', 'et', 'en',
  'chercher', 'trouver', 'recherche',
])

function tokens(value: string): Set<string> {
  const cleaned = value
    .slice(0, 12000)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()

  return new Set(
    (cleaned.match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter(word =>
        word.length >= 2 && !stopWords.has(word)
      )
  )
}

export function canonicalResearchURL(
  value: string
): string | undefined {
  try {
    const url = new URL(value)

    if (!['http:', 'https:'].includes(url.protocol)) {
      return undefined
    }

    if (url.username || url.password) {
      return undefined
    }

    url.hash = ''

    const remove: string[] = []

    url.searchParams.forEach((_value, key) => {
      if (/^(utm_.+|fbclid|gclid|msclkid|dclid)$/i.test(key)) {
        remove.push(key)
      }
    })

    for (const key of remove) {
      url.searchParams.delete(key)
    }

    url.searchParams.sort()

    return url.toString()
  } catch {
    return undefined
  }
}

function overlap(
  query: Set<string>,
  source: Set<string>
): number {
  let matches = 0

  for (const term of query) {
    if (source.has(term)) matches++
  }

  return matches
}

export function rankResearchLinks(
  query: string,
  links: readonly ResearchLink[],
  visited: readonly string[] = [],
  limit = 8
): RankedLink[] {
  const terms = tokens(query)

  const excluded = new Set(
    visited.map(canonicalResearchURL)
  )

  const unique = new Map<string, RankedLink>()

  const maximum = Number.isFinite(limit)
    ? Math.max(0, Math.min(30, Math.floor(limit)))
    : 8

  for (const link of links.slice(0, 500)) {
    const canonical = canonicalResearchURL(link.url)

    if (!canonical || excluded.has(canonical)) {
      continue
    }

    const parsed = new URL(canonical)

    let path = parsed.pathname

    try {
      path = decodeURIComponent(path)
    } catch {
      // Preserve the original path if decoding fails.
    }

    const title = tokens(link.title ?? '')
    const snippet = tokens(link.snippet ?? '')
    const address = tokens(parsed.hostname + ' ' + path)

    const score =
      overlap(terms, title) * 5 +
      overlap(terms, snippet) * 2 +
      overlap(terms, address) * 3

    const candidate: RankedLink = {
      ...link,
      canonical,
      score,
    }

    const previous = unique.get(canonical)

    if (!previous || score > previous.score) {
      unique.set(canonical, candidate)
    }
  }

  return [...unique.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, maximum)
}
