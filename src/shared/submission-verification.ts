export interface SubmissionPage {
  url: string
  title: string
  text: string
  intervention?: string
  obstacle?: unknown
}

export interface SubmissionEvidence {
  source: string
  excerpt: string
  detectedAt: number
}

function normalize(value: string) {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

const successMessages = [
  'application successfully submitted',
  'your application has been submitted',
  'your application has been received',
  'we have received your application',
  'thank you for your application',
  'thank you for applying',
  'application submitted successfully',
  'application received successfully',
  'your application was successfully submitted',
  'votre candidature a bien ete envoyee',
  'votre candidature a ete envoyee',
  'votre candidature a bien ete recue',
  'nous avons bien recu votre candidature',
  'merci pour votre candidature',
  'candidature envoyee avec succes',
  'candidature soumise avec succes',
]

const negativeMessages = [
  'application not submitted',
  'application was not submitted',
  'application has not been submitted',
  'submission failed',
  'failed to submit',
  'unable to submit',
  'could not submit',
  'application unsuccessful',
  'please complete all required fields',
  'error submitting',
  'candidature non envoyee',
  "votre candidature n'a pas ete envoyee",
  "echec de l'envoi",
  'erreur lors de',
  'veuillez remplir',
  'impossible de soumettre',
]

const conditionalMessages = [
  'once your application has been submitted',
  'after your application has been submitted',
  'when your application has been submitted',
  'if your application has been submitted',
  'you will receive',
  'you will see',
  'example confirmation',
  'preview confirmation',
  'confirmation template',
  'une fois votre candidature',
  'vous recevrez',
  'exemple de confirmation',
]

function safeEvidenceURL(value: string) {
  try {
    const url = new URL(value)

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password
    ) return undefined

    // Avoid storing tracking data and private URL parameters.
    return url.origin
  } catch {
    return undefined
  }
}

export function detectSubmission(
  page: SubmissionPage,
  now = Date.now(),
): SubmissionEvidence | undefined {
  if (page.intervention || page.obstacle) {
    return undefined
  }

  const source = safeEvidenceURL(page.url)
  if (!source) return undefined

  const original = [
    page.title.slice(0, 180),
    page.text.slice(0, 4000),
  ].join(' ').replace(/\s+/g, ' ').trim()

  const normalized = normalize(original)

  if (!normalized) return undefined

  if (
    negativeMessages.some(message =>
      normalized.includes(message)
    ) ||
    conditionalMessages.some(message =>
      normalized.includes(message)
    )
  ) {
    return undefined
  }

  // Match complete confirmation phrases rather than
  // generic words such as "success" or "thank you".
  for (const phrase of successMessages) {
    const index = normalized.indexOf(phrase)

    if (index < 0) continue

    const before = normalized[index - 1] ?? ' '
    const after = normalized[index + phrase.length] ?? ' '

    if (
      /[\p{L}\p{N}]/u.test(before) ||
      /[\p{L}\p{N}]/u.test(after)
    ) continue

    const excerpt = normalized.slice(
      Math.max(0, index - 25),
      index + phrase.length + 40,
    ).trim()

    return {
      source,
      excerpt,
      detectedAt: now,
    }
  }

  return undefined
}

export function formatSubmissionEvidence(
  evidence: SubmissionEvidence,
): string {
  return [
    'Browser-detected confirmation:',
    evidence.excerpt,
    `Website: ${evidence.source}`,
    `Detected: ${new Date(
      evidence.detectedAt
    ).toISOString()}`,
  ].join('\n')
}
