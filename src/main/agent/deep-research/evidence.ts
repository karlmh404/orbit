import type { PublicDocument } from './extract'
import type { ObservationRecord } from '../context'
import { sanitizeObservation } from '../context'
import { clean } from '../redact'
import {
  isSearchResults,
  researchURL,
} from '../research'

export function readerObservation(
  document: PublicDocument,
  id: number,
): ObservationRecord | undefined {
  const key = researchURL(document.url)

  if (!key || isSearchResults(key)) return

  if (
    /access denied|verify you are human|captcha|sign in|just a moment|connexion requise/i
      .test(document.title)
  ) return

  const passages: string[] = []
  let length = 0

  for (const passage of document.passages) {
    const text = clean(passage.text, 800)

    if (
      text.length < 20 ||
      text.includes('[redacted]')
    ) continue

    if (length + text.length + 1 > 3200) continue

    passages.push(text)
    length += text.length + 1
  }

  if (length < 100) return

  const page = sanitizeObservation({
    url: document.url,
    title: document.title,
    text: passages.join(' '),
    elements: [],
    truncated: true,
  })

  if (
    !page.url ||
    page.url.includes('[redacted]')
  ) return

  return {
    id,
    page,
    pageKey: key,
    version: -1,
    readAt: Date.now(),
    readerPassages: passages,
  }
}
