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

export interface ApplicationsAPI {
  list(): Promise<ApplicationReply<JobApplication[]>>
  save(input: ApplicationInput):
    Promise<ApplicationReply<JobApplication>>
  remove(id: string): Promise<ApplicationReply<boolean>>
}
