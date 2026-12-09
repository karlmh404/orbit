import type {
  ApplicationInput,
  JobApplication,
} from './applications'

export function canRecordSubmission(
  job: JobApplication,
): boolean {
  return [
    'found',
    'shortlisted',
    'prepared',
  ].includes(job.status)
}

export function recordConfirmedSubmission(
  job: JobApplication,
  confirmation: string,
  timestamp = Date.now(),
): ApplicationInput {
  if (!canRecordSubmission(job)) {
    throw new Error(
      'This application cannot be marked as newly submitted.'
    )
  }

  const evidence = confirmation.trim()

  if (evidence.length < 8 || evidence.length > 1000) {
    throw new Error(
      'Enter a clear submission confirmation.'
    )
  }

  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    throw new Error('Invalid submission date.')
  }

  const receipt = [
    '[User-confirmed submission]',
    `Date: ${new Date(timestamp).toISOString()}`,
    `Confirmation: ${evidence}`,
  ].join('\n')

  const remaining = Math.max(
    0, 12000 - receipt.length - 2
  )

  return {
    id: job.id,
    company: job.company,
    title: job.title,
    location: job.location,
    url: job.url,
    status: 'applied',
    notes: [
      job.notes.slice(0, remaining),
      receipt,
    ].filter(Boolean).join('\n\n'),
  }
}
