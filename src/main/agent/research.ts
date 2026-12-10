import type { AgentRun } from '../../shared/agent'
import type { BrowserElement } from '../../shared/browser'
import type { ObservationRecord } from './context'
import { clean, safeObservationURL } from './redact'

export function researchURL(raw: string): string {
  try {
    let url = new URL(raw)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return ''
    // Resolve only the published target parameter of familiar search redirect links.
    const host = url.hostname.replace(/^www\./, '')
    const target = host === 'duckduckgo.com' && url.pathname === '/l/' ? url.searchParams.get('uddg') :
      host === 'google.com' && url.pathname === '/url' ? url.searchParams.get('q') ?? url.searchParams.get('url') : null
    if (target) url = new URL(target)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return ''
    if ([...url.searchParams.keys()].some((key) => /token|secret|password|credential|cookie|(?:^|_)code$|email/i.test(key))) return ''
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) if (/^(?:utm_|gclid$|fbclid$)/i.test(key)) url.searchParams.delete(key)
    url.searchParams.sort()
    return url.href.length <= 2048 ? url.href : ''
  } catch { return '' }
}

export function isSearchResults(key: string) {
  if (!key) return false
  const url = new URL(key)
  const host = url.hostname.replace(/^www\./, '')
  return url.searchParams.has('q') && (host === 'duckduckgo.com' ||
    ((host === 'bing.com' || host === 'google.com') && url.pathname === '/search'))
}

export function sources(elements: BrowserElement[]) {
  const links = new Map<string, { url: string; label: string; ref: string; hasQuery: boolean }>()
  for (const element of elements) {
    const url = element.destination && researchURL(element.destination)
    if (!url || !element.label || links.has(url)) continue
    // Expose public destination paths, not arbitrary page-supplied query data.
    const safe = safeObservationURL(url)
    if (safe && !safe.includes('[redacted]')) links.set(url, { url: safe, label: element.label, ref: element.ref, hasQuery: new URL(url).search.length > 0 })
  }
  return [...links.values()].slice(0, 12)
}

export interface ResearchState {
  searches: Set<string>
  visits: Map<string, 'read' | 'irrelevant' | 'blocked' | 'failed'>
  searchResults: Set<number>
  searchPages: Set<string>
  cookies: Set<string>
  reviewed: Set<string>
}

export function researchContext(run: AgentRun, state: ResearchState) {
  const missing = run.criteria.map((criterion, index) => ({ index: index + 1, criterion }))
    .filter(({ criterion }) => !run.evidence.some((item) => item.criterion === criterion))
  return {
    remainingCriteria: missing.map(({ index }) => index),
    suggestedActionsPerRemainingCriterion: Math.floor((run.budgets.actions - run.actions) / Math.max(1, missing.length)),
    findings: run.evidence,
    visited: [...state.visits].slice(-10).map(([url, outcome]) => ({ url: safeObservationURL(url), outcome })),
    attemptedQueries: [...state.searches].slice(-5),
    searchObservations: [...state.searchResults].slice(-6),
  }
}

export function recordFindings(run: AgentRun, record: ObservationRecord, claims: { criterion: number; excerpt: string }[]) {
  if (record.page.obstacle || record.page.intervention || !record.page.url) return 0
  let added = 0
  for (const claim of claims) {
    const criterion = run.criteria[claim.criterion - 1]
    const excerpt = clean(claim.excerpt, 440)
    if (!criterion || excerpt.length < 8 || excerpt.includes('[redacted]') || !record.page.text.includes(excerpt)) continue
    if (
      record.readerPassages &&
      !record.readerPassages.some(
        passage => passage.includes(excerpt)
      )
    ) continue
    if (run.evidence.some((item) => item.criterion === criterion && item.source === record.page.url)) continue
    if (run.evidence.length >= 12) break
    run.evidence.push({ criterion, excerpt, source: record.page.url })
    added++
  }
  run.verified = new Set(run.evidence.map(({ criterion }) => criterion)).size
  return added
}
