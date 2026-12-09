export const applicationStatuses = [
  'found', 'shortlisted', 'prepared', 'applied',
  'interview', 'offer', 'rejected', 'withdrawn',
] as const

export type ApplicationStatus =
  typeof applicationStatuses[number]

export interface ApplicationInput {
  id?: string
  company: string
  title: string
  location: string
  url: string
  status: ApplicationStatus
  notes: string
}

export interface JobApplication extends ApplicationInput {
  id: string
  createdAt: number
  updatedAt: number
}

export type ApplicationReply<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

export interface ApplicationDraftRequest {
  id: string
  model: string
  language: 'fr' | 'en'
  document: string
  consent: true
}

export interface ApplicationDraft {
  letter: string
  strengths: string[]
  unknowns: string[]
}

export interface SaveApplicationDraftInput {
  id: string
  expectedJobUpdatedAt: number
  language: 'fr' | 'en'
  document: string
  draft: ApplicationDraft
}

export interface SavedApplicationDraft {
  id: string
  jobUpdatedAt: number
  language: 'fr' | 'en'
  document: string
  draft: ApplicationDraft
  savedAt: number
}

export interface ApplicationsAPI {
  confirmSubmission(input: {
    id: string
    expectedJobUpdatedAt: number
    confirmation: string
    consent: true
  }): Promise<ApplicationReply<JobApplication>>
  getDraft(id: string):
    Promise<ApplicationReply<SavedApplicationDraft | null>>
  saveDraft(input: SaveApplicationDraftInput):
    Promise<ApplicationReply<SavedApplicationDraft>>
  prepare(input: ApplicationDraftRequest):
    Promise<ApplicationReply<ApplicationDraft>>
  list(): Promise<ApplicationReply<JobApplication[]>>
  save(input: ApplicationInput):
    Promise<ApplicationReply<JobApplication>>
  remove(id: string): Promise<ApplicationReply<boolean>>
}
