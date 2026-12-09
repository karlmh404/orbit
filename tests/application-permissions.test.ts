import { describe, it, expect } from 'vitest'

import {
  authorizeApplicationField,
} from '../src/main/agent/application-permissions'

import {
  authorize,
} from '../src/main/agent/permissions'

import type { BrowserElement } from '../src/shared/browser'

const url = 'https://example.com/apply'

const task = {
  url,
  consent: true as const,
  values: {
    firstName: 'Example',
    email: 'candidate@example.com',
    phone: '+33123456789',
    coverLetter: 'Professional motivation. '.repeat(100),
  },
}

function element(
  label: string,
  interaction: BrowserElement['interaction'] = 'prepare',
): BrowserElement {
  return {
    ref: '1',
    label,
    role: 'textbox',
    disabled: false,
    interaction,
  }
}

function check(
  control: BrowserElement,
  text: string,
  address = url,
  tool = 'browser.type',
) {
  return authorizeApplicationField({
    task,
    tool,
    args: { ref: '1', text },
    element: control,
    url: address,
  })
}

describe('Approved application field authorization', () => {
  it('allows approved names', () => {
    expect(check(
      element('First name'),
      task.values.firstName,
    ).pagePolicy).toBe('application_prepare')
  })

  it('allows explicitly approved email addresses', () => {
    expect(check(
      element('Email', 'restricted'),
      task.values.email,
    ).kind).toBe('allow')
  })

  it('allows explicitly approved phone numbers', () => {
    expect(check(
      element('Phone', 'restricted'),
      task.values.phone,
    ).kind).toBe('allow')
  })

  it('supports long motivation letters', () => {
    expect(task.values.coverLetter.length)
      .toBeGreaterThan(300)

    expect(check(
      element('Cover letter'),
      task.values.coverLetter,
    ).kind).toBe('allow')
  })

  it('rejects different contact information', () => {
    expect(check(
      element('Email', 'restricted'),
      'different@example.com',
    ).kind).toBe('deny')
  })

  it('rejects a different website origin', () => {
    expect(check(
      element('Email', 'restricted'),
      task.values.email,
      'https://different.example.com/apply',
    ).kind).toBe('deny')
  })

  it('rejects disabled controls', () => {
    expect(check({
      ...element('Email', 'restricted'),
      disabled: true,
    }, task.values.email).kind).toBe('deny')
  })

  it('rejects password fields', () => {
    expect(check({
      ...element('Email', 'restricted'),
      role: 'password',
    }, task.values.email).kind).toBe('deny')
  })

  it('rejects file upload controls', () => {
    expect(check({
      ...element('Cover letter', 'restricted'),
      role: 'file',
    }, task.values.coverLetter).kind).toBe('deny')
  })

  it('rejects external submission actions', () => {
    expect(check(
      element('Email', 'restricted'),
      task.values.email,
      url,
      'browser.click',
    ).kind).toBe('deny')
  })

  it('preserves ordinary AI contact restrictions', () => {
    expect(authorize({
      tool: 'browser.type',
      args: {
        ref: '1',
        text: task.values.email,
      },
      risk: 'reversible',
      objective: task.values.email,
      element: element('Email', 'restricted'),
      url,
      local: false,
    }).kind).toBe('pause')
  })

  it('preserves ordinary AI long-text restrictions', () => {
    expect(authorize({
      tool: 'browser.type',
      args: {
        ref: '1',
        text: task.values.coverLetter,
      },
      risk: 'reversible',
      objective: task.values.coverLetter,
      element: element('Cover letter'),
      url,
      local: false,
    }).kind).toBe('pause')
  })
})
