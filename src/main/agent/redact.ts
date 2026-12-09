const secretPatterns: RegExp[] = [
  /\b(?:bearer\s+|(?:password|passwd|passcode|secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|authorization|set-cookie|cookie|otp|verification code)\s*[:=]\s*)[^\s,;<>]+/gi,
  /\b(?:sk-[a-zA-Z0-9_-]{10,}|eyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)\b/g,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  /\b(?:\d[ -]?){12,19}\b/g,
]

export function clean(text: string, limit: number): string {
  let safe = text.slice(0, Math.max(limit * 2, 1024)).replace(/[\x00-\x1f\x7f]+/g, ' ')
  for (const pattern of secretPatterns) safe = safe.replace(pattern, '[redacted]')
  return safe.slice(0, limit).trim()
}

export function sourceURL(input: string): string {
  try {
    const url = new URL(input)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    return url.origin
  } catch { return '' }
}

export function safeObservationURL(input: string): string {
  const origin = sourceURL(input)
  if (!origin) return ''
  const url = new URL(input)
  const path = url.pathname.split('/').map((part) => part.length > 36 || /^[a-f0-9-]{16,}$/i.test(part) ||
    /%40|(?:token|secret|password|sessionid)=/i.test(part) ? '[redacted]' : part).join('/')
  return clean(origin + path, 320)
}
