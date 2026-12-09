export const memoryCategories = [
  'identity',
  'education',
  'experience',
  'skill',
  'project',
  'preference',
  'objective',
  'language',
  'general',
] as const

export type MemoryCategory = typeof memoryCategories[number]

export interface MemoryInput {
  id?: string
  category: MemoryCategory
  key: string
  value: string
}

export interface MemoryFact extends MemoryInput {
  id: string
  createdAt: number
  updatedAt: number
}

export type MemoryReply<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

export interface MemoryDocument {
  id: string
  name: string
  format: 'pdf' | 'txt'
  size: number
  sha256: string
  characters: number
  importedAt: number
}

export interface DocumentAPI {
  exportPDF(id: string):
    Promise<MemoryReply<{ name: string } | null>>
  list(): Promise<MemoryReply<MemoryDocument[]>>
  importFile(): Promise<MemoryReply<MemoryDocument | null>>
  read(id: string): Promise<MemoryReply<string>>
  remove(id: string): Promise<MemoryReply<boolean>>
}

export interface MemoryAPI {
  documents: DocumentAPI
  list(): Promise<MemoryReply<MemoryFact[]>>
  save(input: MemoryInput): Promise<MemoryReply<MemoryFact>>
  remove(id: string): Promise<MemoryReply<boolean>>
}
