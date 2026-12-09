import {
  normalizeFormLabel,
  type FormControl,
} from './application-form'

const cvLabels = new Set([
  'cv',
  'resume',
  'curriculum vitae',
  'upload cv',
  'upload resume',
  'attach cv',
  'attach resume',
  'cv pdf',
  'resume pdf',
  'deposer votre cv',
  'joindre votre cv',
  'telecharger votre cv',
  'votre cv',
])

export function identifyCVControl(
  elements: readonly FormControl[],
): FormControl | undefined {
  const matches = elements.filter(element =>
    !element.disabled &&
    element.role === 'file' &&
    cvLabels.has(normalizeFormLabel(element.label))
  )

  return matches.length === 1
    ? matches[0]
    : undefined
}

export function acceptsPDF(value: string): boolean {
  const types = value.toLowerCase()
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)

  return !types.length ||
    types.includes('.pdf') ||
    types.includes('application/pdf') ||
    types.includes('*/*')
}
