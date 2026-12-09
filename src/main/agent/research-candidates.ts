import { rankResearchLinks } from './ranking'

interface SearchElement {
  label: string
  interaction?: string | null
  destination?: string | null
  disabled?: boolean
}

export function rankSearchCandidates(
  query: string,
  searchURL: string,
  elements: readonly SearchElement[],
  visited: readonly string[] = [],
  limit = 3,
): string[] {
  let origin: string

  try {
    origin = new URL(searchURL).origin
  } catch {
    return []
  }

  const links = elements.flatMap(element => {
    if (
      element.disabled ||
      element.interaction !== 'link' ||
      !element.destination
    ) return []

    try {
      const url = new URL(element.destination)

      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.origin === origin ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        /\[redacted\]|%5bredacted%5d/i.test(url.href)
      ) return []

      return [{
        url: url.href,
        title: element.label,
      }]
    } catch {
      return []
    }
  })

  return rankResearchLinks(query, links, visited, limit)
    .filter(candidate => candidate.score > 0)
    .map(candidate => candidate.url)
}
