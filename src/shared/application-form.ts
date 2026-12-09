import { z } from 'zod'

export const formFields = [
  'firstName', 'lastName', 'fullName', 'email',
  'phone', 'city', 'linkedin', 'portfolio',
  'coverLetter',
] as const

export type FormField = typeof formFields[number]

export type FormValues = Partial<Record<FormField, string>>

export const formLabels: Record<FormField, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  fullName: 'Full name',
  email: 'Email',
  phone: 'Phone',
  city: 'City of residence',
  linkedin: 'LinkedIn',
  portfolio: 'Portfolio',
  coverLetter: 'Cover letter',
}

const aliases: Record<FormField, readonly string[]> = {
  firstName: ['first name', 'given name', 'forename', 'prenom'],
  lastName: ['last name', 'surname', 'family name', 'nom', 'nom de famille'],
  fullName: ['full name', 'nom complet'],
  email: ['email', 'e mail', 'email address', 'adresse email',
    'adresse e mail', 'courriel', 'adresse electronique'],
  phone: ['phone', 'phone number', 'telephone',
    'numero de telephone', 'mobile phone', 'mobile number',
    'telephone portable'],
  city: ['city', 'ville', 'city of residence', 'ville de residence'],
  linkedin: ['linkedin', 'linkedin url', 'linkedin profile',
    'profil linkedin', 'lien linkedin'],
  portfolio: ['portfolio', 'portfolio url', 'personal website',
    'site personnel', 'lien portfolio'],
  coverLetter: ['cover letter', 'motivation letter',
    'lettre de motivation', 'message de motivation'],
}

export function normalizeFormLabel(value: string) {
  return value.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(required|optional|obligatoire|facultatif)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function identifyFormField(label: string): FormField | undefined {
  const normalized = normalizeFormLabel(label)

  return formFields.find(field =>
    aliases[field].includes(normalized)
  )
}

export function safeFormURL(value: string): string | undefined {
  try {
    const url = new URL(value)

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams.keys()].some(key =>
        /token|password|secret|credential|session|email/i.test(key)
      )
    ) return undefined

    return url.href
  } catch {
    return undefined
  }
}

export function sameFormOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

const fieldText = (max: number) =>
  z.string().trim().min(1).max(max).refine(
    value => !/[\x00-\x08\x0b-\x1f\x7f]/.test(value)
  )

const singleLine = (max: number) =>
  fieldText(max).refine(value => !/[\r\n]/.test(value))

const formValuesSchema = z.strictObject({
  firstName: singleLine(120),
  lastName: singleLine(120),
  fullName: singleLine(240),
  email: singleLine(240).refine(
    value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  ),
  phone: singleLine(80),
  city: singleLine(160),
  linkedin: singleLine(500).refine(
    value => Boolean(safeFormURL(value))
  ),
  portfolio: singleLine(500).refine(
    value => Boolean(safeFormURL(value))
  ),
  coverLetter: fieldText(4000),
}).partial()

const nativeFormSchema = z.strictObject({
  url: z.string().max(2000).refine(
    value => Boolean(safeFormURL(value))
  ),
  values: formValuesSchema,
  attachment: z.strictObject({
    documentId: z.string().uuid(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    consent: z.literal(true),
  }).optional(),
  consent: z.literal(true),
}).refine(value =>
  Object.keys(value.values).length > 0 ||
  Boolean(value.attachment)
)

export type NativeFormTask = z.infer<typeof nativeFormSchema>

const prefix = '[orbit-form] '

export function makeFormObjective(
  url: string,
  values: FormValues,
  attachment?: NativeFormTask['attachment'],
): string {
  const task = nativeFormSchema.parse({
    url: safeFormURL(url),
    values,
    attachment,
    consent: true,
  })

  const objective = prefix + JSON.stringify(task)

  if (objective.length > 7800) {
    throw new Error('The approved form data is too long.')
  }

  return objective
}

export function parseFormObjective(
  objective: string,
): NativeFormTask | undefined {
  if (!objective.startsWith(prefix)) return undefined

  if (objective.length > 7800) {
    throw new Error('Form data exceeds its limit.')
  }

  return nativeFormSchema.parse(
    JSON.parse(objective.slice(prefix.length))
  )
}

export interface FormControl {
  ref: string
  label: string
  role?: string
  interaction?: string | null
  disabled?: boolean
  options?: readonly string[]
}

export interface MatchedFormField {
  field: FormField
  ref: string
  operation: 'browser.type' | 'browser.select'
  value: string
}

export function matchApprovedFields(
  values: FormValues,
  elements: readonly FormControl[],
): MatchedFormField[] {
  const matches: MatchedFormField[] = []

  for (const element of elements) {
    if (element.disabled) continue

    const field = identifyFormField(element.label)
    if (!field) continue

    const value = values[field]
    if (!value) continue

    const role = normalizeFormLabel(element.role ?? '')
    const interaction = normalizeFormLabel(
      element.interaction ?? ''
    )

    if (
      ['sensitive', 'password', 'file', 'button', 'link',
        'submission', 'toggle'].includes(interaction)
    ) continue

    if (
      ['combobox', 'select', 'listbox'].includes(role) ||
      interaction === 'select'
    ) {
      if (!element.options?.includes(value)) continue

      matches.push({
        field, ref: element.ref,
        operation: 'browser.select',
        value,
      })

      continue
    }

    if (
      ['textbox', 'text box', 'text field', 'input',
        'textarea', 'text', 'email', 'tel'].includes(role) ||
      ['text', 'text input', 'editable', 'type'].includes(interaction)
    ) {
      matches.push({
        field, ref: element.ref,
        operation: 'browser.type',
        value,
      })
    }
  }

  // Never guess between duplicate matching controls.
  return matches.filter(match =>
    matches.filter(other =>
      other.field === match.field
    ).length === 1
  )
}

export function suggestFormValues(
  facts: readonly {
    category: string
    key: string
    value: string
  }[],
): FormValues {
  const suggestions: FormValues = {}

  for (const field of formFields) {
    if (field === 'coverLetter') continue

    const possible = [...new Set(
      facts.filter(fact =>
        ['identity', 'general'].includes(fact.category) &&
        identifyFormField(fact.key) === field
      ).map(fact => fact.value.trim())
        .filter(Boolean)
    )]

    if (possible.length !== 1) continue

    const candidate = { [field]: possible[0] }

    if (formValuesSchema.safeParse(candidate).success) {
      suggestions[field] = possible[0]
    }
  }

  return suggestions
}
