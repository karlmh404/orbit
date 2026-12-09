import { describe, it, expect } from 'vitest'

import {
  identifyFormField,
  safeFormURL,
  sameFormOrigin,
  makeFormObjective,
  parseFormObjective,
  matchApprovedFields,
  suggestFormValues,
} from '../src/shared/application-form'

describe('Native application form preparation', () => {
  it('recognizes English fields', () => {
    expect(identifyFormField('First name *'))
      .toBe('firstName')
  })

  it('recognizes French fields', () => {
    expect(identifyFormField('Prénom (obligatoire)'))
      .toBe('firstName')

    expect(identifyFormField('Nom de famille'))
      .toBe('lastName')
  })

  it('ignores ambiguous or sensitive fields', () => {
    for (const label of [
      'Password', 'Nationality', 'Date of birth',
      'Confirm email', 'Name', 'Salary',
    ]) {
      expect(identifyFormField(label)).toBeUndefined()
    }
  })

  it('requires an HTTPS destination', () => {
    expect(safeFormURL('http://example.com/apply'))
      .toBeUndefined()

    expect(safeFormURL('https://example.com/apply'))
      .toBe('https://example.com/apply')
  })

  it('rejects private authentication parameters', () => {
    expect(safeFormURL(
      'https://example.com/apply?token=secret'
    )).toBeUndefined()
  })

  it('checks exact website origins', () => {
    expect(sameFormOrigin(
      'https://example.com/a',
      'https://example.com/b',
    )).toBe(true)

    expect(sameFormOrigin(
      'https://example.com/a',
      'https://other.example.com/b',
    )).toBe(false)
  })

  it('round-trips approved form data', () => {
    const objective = makeFormObjective(
      'https://example.com/apply',
      { firstName: 'Example' },
    )

    expect(parseFormObjective(objective)?.values)
      .toEqual({ firstName: 'Example' })
  })

  it('ignores ordinary agent objectives', () => {
    expect(parseFormObjective('Find internships'))
      .toBeUndefined()
  })

  it('rejects tasks without consent', () => {
    expect(() => parseFormObjective(
      '[orbit-form] ' + JSON.stringify({
        url: 'https://example.com/apply',
        values: { firstName: 'Example' },
        consent: false,
      })
    )).toThrow()
  })

  it('matches only approved values', () => {
    expect(matchApprovedFields(
      { firstName: 'Example' },
      [
        {
          ref: '1',
          label: 'First name',
          role: 'textbox',
        },
        {
          ref: '2',
          label: 'Last name',
          role: 'textbox',
        },
      ],
    )).toEqual([{
      field: 'firstName',
      ref: '1',
      operation: 'browser.type',
      value: 'Example',
    }])
  })

  it('ignores duplicate matching controls', () => {
    expect(matchApprovedFields(
      { firstName: 'Example' },
      ['1', '2'].map(ref => ({
        ref,
        label: 'First name',
        role: 'textbox',
      })),
    )).toEqual([])
  })

  it('does not click buttons or disabled controls', () => {
    expect(matchApprovedFields(
      { firstName: 'Example' },
      [
        {
          ref: '1',
          label: 'First name',
          role: 'button',
          interaction: 'button',
        },
        {
          ref: '2',
          label: 'First name',
          role: 'textbox',
          disabled: true,
        },
      ],
    )).toEqual([])
  })

  it('requires exact native select options', () => {
    expect(matchApprovedFields(
      { city: 'Paris' },
      [{
        ref: '1',
        label: 'City',
        role: 'combobox',
        options: ['Paris', 'Lyon'],
      }],
    )[0]?.operation).toBe('browser.select')

    expect(matchApprovedFields(
      { city: 'Paris' },
      [{
        ref: '1',
        label: 'City',
        role: 'combobox',
        options: ['Lyon'],
      }],
    )).toEqual([])
  })

  it('suggests saved profile facts', () => {
    expect(suggestFormValues([
      {
        category: 'identity',
        key: 'Prénom',
        value: 'Example',
      },
    ])).toEqual({ firstName: 'Example' })
  })

  it('does not guess between conflicting facts', () => {
    expect(suggestFormValues([
      {
        category: 'identity',
        key: 'First name',
        value: 'Example',
      },
      {
        category: 'identity',
        key: 'Prénom',
        value: 'Different',
      },
    ])).toEqual({})
  })
})
