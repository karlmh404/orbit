import type {
  ApplicationDraft,
  JobApplication,
} from './applications'

export function applicationPackage(
  job: JobApplication,
  draft: ApplicationDraft,
  language: 'fr' | 'en',
): string {
  const fr = language === 'fr'

  return [
    `${job.title} — ${job.company}`,
    job.location,
    job.url,
    '',
    fr ? 'LETTRE DE MOTIVATION' : 'COVER LETTER',
    '',
    draft.letter.trim(),
    '',
    fr ? 'POINTS FORTS' : 'RELEVANT STRENGTHS',
    ...draft.strengths.map(item => `- ${item}`),
    '',
    fr ? 'INFORMATIONS À VÉRIFIER' : 'INFORMATION TO VERIFY',
    ...draft.unknowns.map(item => `- ${item}`),
  ].join('\n')
}
