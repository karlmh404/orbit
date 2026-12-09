/** Serialized into a Chromium isolated world. Keep this function self-contained. */
export function createPageWorld(prefix: string) {
  const selector = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only],[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=combobox],[role=textbox]'
  const ids = new WeakMap<Element, number>()
  const entries = new Map<number, { element: WeakRef<Element>; semantics: string }>()
  const prepared = new WeakMap<Element, () => boolean>()
  let sequence = 0

  const tidy = (text: string, limit: number) => text.slice(0, limit * 3).replace(/\s+/g, ' ').trim().slice(0, limit)
  function labelText(root: Element) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let text = ''
    for (let count = 0, node = walker.nextNode(); node && count < 48 && text.length < 240; count++, node = walker.nextNode()) {
      if (!node.parentElement?.closest('select,textarea,script,style,[aria-hidden=true]')) {
        text += ' ' + (node.nodeValue ?? '').slice(0, 240 - text.length)
      }
    }
    return text.trim()
  }
  function label(element: Element) {
    const labelled = element.getAttribute('aria-labelledby')?.slice(0, 360).split(/\s+/).slice(0, 4)
      .map((id) => { const node = document.getElementById(id); return node ? labelText(node) : '' }).join(' ')
    const labels = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement
      ? Array.from(element.labels ?? []).slice(0, 4).map(labelText).join(' ') : ''
    const inputLabel = element instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(element.type) ? element.value : ''
    return tidy(element.getAttribute('aria-label') || labelled || labels || inputLabel ||
      element.getAttribute('placeholder') || element.getAttribute('title') ||
      (element.matches('a,button,summary,[role]') ? labelText(element) : '') ||
      element.getAttribute('name') || '', 180)
  }

  function role(element: Element) {
    const supplied = element.getAttribute('role')
    if (supplied) return tidy(supplied, 32)
    if (element instanceof HTMLInputElement) {
      if (['button', 'submit', 'reset', 'image'].includes(element.type)) return 'button'
      if (['checkbox', 'radio', 'file', 'password'].includes(element.type)) return element.type
      return 'textbox'
    }
    if (element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable)) return 'textbox'
    if (element.localName === 'select') return 'combobox'
    if (element.localName === 'a') return 'link'
    return element.localName
  }

  function eligible(element: Element) {
    return element.isConnected && element.ownerDocument === document &&
      element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible' &&
      !element.closest('[inert],[aria-hidden=true]')
  }

  const disabled = (element: Element) => element.matches(':disabled') || !!element.closest('[aria-disabled=true]')
  function interaction(element: Element): 'link' | 'prepare' | 'toggle' | 'review' | 'restricted' {
    const details = [label(element), element.getAttribute('autocomplete'), element.getAttribute('name'),
      element.getAttribute('aria-description'), element.closest('form')?.getAttribute('action')].join(' ')
    const href = element instanceof HTMLAnchorElement ? element.href : ''
    const caution = /\b(?:password|passcode|otp|mfa|captcha|verification code|one.time|secret|token|payment|credit card|bank|ssn|social security|passport|e.?mail|phone|address|purchase|checkout|pay|buy|delete|unsubscribe|transfer|sign.?in|log.?in|log.?out|sign.?up|register|account recovery|accept terms|authorize payment|finalize purchase|sign contract)\b/i
    if (caution.test(details + ' ' + href) || element.matches('input[type=password],input[type=file],input[type=email],input[type=tel]')) return 'restricted'
    if (element instanceof HTMLAnchorElement && /^https?:/.test(href) &&
        !element.hasAttribute('download') && !element.hasAttribute('onclick') &&
        !/[?&](?:action|delete|token|code)=/i.test(href)) return 'link'
    if (element.matches('details > summary,input[type=checkbox],input[type=radio]') && !element.hasAttribute('onclick')) return 'toggle'
    if (element.matches('input,textarea,select,[contenteditable]') && role(element) !== 'button') return 'prepare'
    return 'review'
  }

  function approvedContactControl(element: Element) {
    if (!(element instanceof HTMLInputElement)) return false

    if (!['email', 'tel', 'text'].includes(element.type)) {
      return false
    }

    const normalized = label(element)
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\b(required|optional|obligatoire|facultatif)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    const email = [
      'email', 'e mail', 'email address',
      'adresse email', 'adresse e mail',
      'courriel', 'adresse electronique',
    ].includes(normalized)

    const phone = [
      'phone', 'phone number', 'telephone',
      'numero de telephone', 'mobile phone',
      'mobile number', 'telephone portable',
    ].includes(normalized)

    const metadata = [
      element.name,
      element.id,
      element.autocomplete,
      element.getAttribute('aria-description'),
    ].join(' ')

    if (/(password|passcode|otp|mfa|captcha|secret|token|payment|credit.card|bank|passport)/i.test(metadata)) {
      return false
    }

    return (email && ['email', 'text'].includes(element.type)) ||
      (phone && ['tel', 'text'].includes(element.type))
  }

  const semantics = (element: Element) => JSON.stringify([
    element.localName, role(element), label(element), element.getAttribute('type'),
    element.id, element.getAttribute('name'), element.getAttribute('href'),
    element.getAttribute('formaction'), element.closest('form')?.getAttribute('action'),
    element.closest('form')?.getAttribute('method'), element.getAttribute('formmethod'), interaction(element),
    element instanceof HTMLAnchorElement ? element.href : undefined,
  ])

  function reference(element: Element) {
    let id = ids.get(element)
    const fingerprint = semantics(element)
    if (id === undefined || entries.get(id)?.semantics !== fingerprint) {
      id = ++sequence
      ids.set(element, id)
      entries.set(id, { element: new WeakRef(element), semantics: fingerprint })
      if (entries.size > 512) entries.delete(entries.keys().next().value!)
    }
    return `${prefix}:${id}`
  }

  function cookieContainer() {
    return [...document.querySelectorAll('dialog[open],[role=dialog],[aria-modal=true],[id*="cookie" i],[id*="consent" i]')].slice(0, 60)
      .find((node) => eligible(node) && /\b(?:cookies?|tracking|consent)\b/i.test(label(node) + ' ' + labelText(node)) &&
        !!node.querySelector('button,[role=button],input[type=button]'))
  }

  function rejectsCookies(element: Element, dialog: Element | undefined) {
    return !!dialog?.contains(element) && element instanceof HTMLButtonElement && !element.form &&
      !disabled(element) && eligible(element) &&
      /^(?:reject all(?: cookies)?|decline all(?: cookies)?|necessary cookies only|only necessary cookies|use necessary cookies only|accept only necessary cookies|reject non-essential cookies|essential cookies only)$/i.test(label(element))
  }

  function observe(agent: boolean) {
    const intervention = [...document.querySelectorAll('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare"],[data-sitekey]')]
      .slice(0, 20).some(eligible) ? 'captcha' :
      [...document.querySelectorAll('form input[type=password],input[autocomplete=one-time-code]')]
        .slice(0, 20).some(eligible) ? 'authentication' : undefined
    if (agent && intervention) {
      return { title: '', url: location.origin, text: '', elements: [], truncated: false, intervention }
    }
    const cookie = agent ? cookieContainer() : undefined
    const reject = cookie && [...cookie.querySelectorAll('button')].slice(0, 30)
      .find((button) => rejectsCookies(button, cookie))
    const modal = agent && [...document.querySelectorAll('dialog[open],[aria-modal=true]')].slice(0, 20).some(eligible)
    const obstacle = cookie ? { kind: 'cookie', rejectRef: reject ? reference(reject) : undefined } :
      modal ? { kind: 'overlay' } : undefined
    const elements = []
    const root = document.body ?? document.documentElement
    let truncated = false
    let optionBudget = 60
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    let text = ''
    let scanned = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++scanned > 6000) { truncated = true; break }
      if (node instanceof Element && node.matches(selector) && eligible(node)) {
        if (elements.length === 40) { truncated = true; continue }
        let options: string[] | undefined
        if (node instanceof HTMLSelectElement) {
          const count = Math.min(12, optionBudget, node.options.length)
          options = Array.from({ length: count }, (_, index) => tidy(node.options[index].label, 120))
          optionBudget -= count
          if (count < node.options.length) truncated = true
        }
        elements.push({ ref: reference(node), role: role(node), label: label(node), disabled: disabled(node),
          options, interaction: interaction(node),
          destination: agent && node instanceof HTMLAnchorElement && interaction(node) === 'link' ? node.href.slice(0, 2048) : undefined,
          preparationMatches: agent ? prepared.get(node)?.() : undefined })
      }
      if (node.nodeType === Node.TEXT_NODE && text.length < 4000) {
        const parent = node.parentElement
        if (!parent || parent.closest('script,style,noscript,template,textarea,input,[contenteditable],select') || !eligible(parent)) continue
        const part = tidy(node.textContent ?? '', 4000 - text.length)
        if (part) text += (text ? ' ' : '') + part
      }
    }
    return { title: document.title.slice(0, 180), url: location.href.slice(0, 8192),
      text: text.slice(0, 4000), elements, intervention, obstacle, position: { x: scrollX, y: scrollY }, truncated: truncated || text.length >= 4000 }
  }

  const fail = (code: string, message: string) => ({ ok: false, error: { code, message } })
  const ok = (value: unknown) => ({ ok: true, value })

  function run(action: string, payload: { ref?: string; text?: string; label?: string; x?: number; y?: number; attachment?: {
    origin: string
    name: string
    base64: string
    size: number
  }; agent?: 'application_attachment' | 'application_prepare' | 'observe' | 'cookie_reject' | 'prepare' | 'toggle' | 'link' | 'fixture' | 'approved' }, deadline: number) {
    if (Date.now() >= deadline) return fail('timeout', 'The browser operation timed out.')
    if (action === 'observe') return ok(observe(payload.agent === 'observe'))
    if (action === 'scroll') {
      window.scrollBy({ left: payload.x ?? 0, top: payload.y ?? 0, behavior: 'instant' })
      return ok({ x: window.scrollX, y: window.scrollY })
    }
    const ref = payload.ref ?? ''
    if (!ref.startsWith(`${prefix}:`)) return fail('stale_reference', 'Observe this tab again to get a current element reference.')
    const entry = entries.get(Number(ref.slice(prefix.length + 1)))
    const element = entry?.element.deref()
    const stillCurrent = () => element && element.isConnected && element.ownerDocument === document &&
      element.matches(selector) && semantics(element) === entry?.semantics
    if (!element || !stillCurrent()) return fail('stale_reference', 'The referenced element changed or was removed. Observe the page again.')
    if (!eligible(element) || disabled(element)) return fail('not_interactive', 'The referenced element is hidden or disabled.')
    if (action === 'attach_cv') {
      const attachment = payload.attachment

      if (
        payload.agent !== 'application_attachment' ||
        !attachment ||
        location.origin !== attachment.origin ||
        location.protocol !== 'https:' ||
        !(element instanceof HTMLInputElement) ||
        element.type !== 'file' ||
        element.files?.length ||
        attachment.size < 1 ||
        attachment.size > 5 * 1024 * 1024 ||
        attachment.base64.length > 7_000_000 ||
        !/^[^\\/\x00-\x1f]+\.pdf$/i.test(attachment.name)
      ) {
        return fail(
          'not_interactive',
          'The CV attachment was not authorized.'
        )
      }

      const normalizedLabel = (node: Element) =>
        label(node).normalize('NFKD')
          .replace(/\p{M}/gu, '')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .replace(/\b(required|optional|obligatoire|facultatif)\b/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()

      const allowedLabels = [
        'cv', 'resume', 'curriculum vitae',
        'upload cv', 'upload resume',
        'attach cv', 'attach resume',
        'cv pdf', 'resume pdf',
        'deposer votre cv', 'joindre votre cv',
        'telecharger votre cv', 'votre cv',
      ]

      const candidates = [...document.querySelectorAll(
        'input[type=file]'
      )].filter(node =>
        eligible(node) &&
        !disabled(node) &&
        allowedLabels.includes(normalizedLabel(node))
      )

      if (candidates.length !== 1 ||
          candidates[0] !== element) {
        return fail(
          'not_interactive',
          'The CV attachment field is missing or ambiguous.'
        )
      }

      const accepted = element.accept.toLowerCase()
        .split(',')
        .map(value => value.trim())
        .filter(Boolean)

      if (
        accepted.length &&
        !accepted.some(value =>
          ['.pdf', 'application/pdf', '*/*'].includes(value)
        )
      ) {
        return fail(
          'unsupported_element',
          'This control does not accept PDF documents.'
        )
      }

      const current = observe(true)

      if (current.intervention || current.obstacle) {
        return fail(
          'not_interactive',
          'Complete the website intervention manually.'
        )
      }

      const decoded = atob(attachment.base64)

      if (decoded.length !== attachment.size) {
        return fail(
          'invalid_arguments',
          'PDF content length did not match.'
        )
      }

      const bytes = Uint8Array.from(
        decoded, char => char.charCodeAt(0)
      )

      const file = new File(
        [bytes],
        attachment.name,
        { type: 'application/pdf' }
      )

      const transfer = new DataTransfer()
      transfer.items.add(file)

      if (
        !stillCurrent() ||
        !eligible(element) ||
        disabled(element) ||
        location.origin !== attachment.origin
      ) {
        return fail(
          'stale_reference',
          'The upload control changed.'
        )
      }

      element.files = transfer.files

      const matches = () =>
        element.files?.length === 1 &&
        element.files[0] === file &&
        element.files[0].name === attachment.name &&
        element.files[0].size === attachment.size

      if (!matches()) {
        return fail(
          'not_interactive',
          'The file input did not retain the PDF.'
        )
      }

      element.dispatchEvent(new Event('input', {
        bubbles: true,
        composed: true,
      }))

      if (stillCurrent()) {
        element.dispatchEvent(new Event('change', {
          bubbles: true,
        }))
      }

      if (!stillCurrent() || !matches()) {
        return fail(
          'not_interactive',
          'Attachment status is uncertain. Review manually.'
        )
      }

      return ok({ attached: true })
    }

    if (payload.agent) {
      const current = interaction(element)
      const fixture = location.origin === 'http://127.0.0.1:4179' && location.pathname === '/' &&
        element instanceof HTMLButtonElement && !element.form && label(element) === 'Apply locally'
      const permitted = action === 'click'
        ? current !== 'restricted' && (payload.agent === 'approved' || (payload.agent === 'cookie_reject' && rejectsCookies(element, cookieContainer())) ||
          (payload.agent === 'link' && current === 'link') || (payload.agent === 'toggle' && current === 'toggle') || (payload.agent === 'fixture' && fixture))
        : payload.agent === 'application_prepare'
          ? (
              (action === 'type' || action === 'select') &&
              (
                current === 'prepare' ||
                (action === 'type' && approvedContactControl(element))
              )
            )
          : payload.agent === 'prepare' && current === 'prepare'
      if (!permitted) return fail('not_interactive', 'The element no longer meets the approved interaction policy.')
    }

    const preparing =
      payload.agent === 'prepare' ||
      payload.agent === 'application_prepare'

    function preparedResult(changed: boolean, matches: () => boolean) {
      if (preparing && element) prepared.set(element, matches)
      return ok({ ref, changed })
    }

    switch (action) {
      case 'click': {
        if (!(element instanceof HTMLElement) || element.matches('input[type=file]')) break
        // Check the exact node after scrolling and avoid clicking through overlays.
        element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        if (!stillCurrent()) return fail('stale_reference', 'The referenced element changed while scrolling.')
        const box = element.getBoundingClientRect()
        const left = Math.max(0, box.left), top = Math.max(0, box.top)
        const right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom)
        const hit = right > left && bottom > top ? document.elementFromPoint((left + right) / 2, (top + bottom) / 2) : null
        if (!hit || !element.contains(hit)) return fail('not_interactive', 'The referenced element is covered or outside the viewport.')
        if (payload.agent === 'link' && element instanceof HTMLAnchorElement) {
          location.assign(element.href)
        } else element.click()
        return ok({ ref })
      }
      case 'type': {
        const text = payload.text ?? ''
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          if (element.readOnly) return fail('not_interactive', 'The input is read-only.')
          if (element instanceof HTMLInputElement && !['text', 'search', 'email', 'tel', 'url', 'number'].includes(element.type)) break
          const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
          element.focus({ preventScroll: true })
          if (!stillCurrent()) return fail('stale_reference', 'The referenced input changed when focused.')
          if (disabled(element) || element.readOnly) return fail('not_interactive', 'The input became read-only or disabled.')
          const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
          const previous = element.value
          if (preparing && previous === text) return preparedResult(false, () => element.value === text)
          setValue?.call(element, text)
          if (element.value !== text) {
            setValue?.call(element, previous)
            return fail('invalid_arguments', 'The text is invalid for this input type.')
          }
          element.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
          if (stillCurrent()) element.dispatchEvent(new Event('change', { bubbles: true }))
          if (preparing && (!stillCurrent() || element.value !== text)) {
            return fail('not_interactive', 'The field did not retain the requested text. Observe the page again.')
          }
          return preparedResult(previous !== text, () => element.value === text)
        }
        if (element instanceof HTMLElement && element.isContentEditable) {
          element.focus({ preventScroll: true })
          if (!stillCurrent()) return fail('stale_reference', 'The referenced editor changed when focused.')
          const changed = element.textContent !== text
          if (preparing && !changed) return preparedResult(changed, () => element.textContent === text)
          element.textContent = text
          element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
          if (preparing && (!stillCurrent() || element.textContent !== text)) {
            return fail('not_interactive', 'The editor did not retain the requested text. Observe the page again.')
          }
          return preparedResult(changed, () => element.textContent === text)
        }
        break
      }
      case 'select': {
        if (!(element instanceof HTMLSelectElement) || element.multiple) break
        const matches = Array.from(element.options).filter((option) => tidy(option.label, 120) === payload.label)
        if (matches.length > 1) return fail('ambiguous_option', 'Multiple options have that label.')
        const option = matches[0]
        if (!option || option.disabled || option.closest('optgroup[disabled]')) return fail('not_interactive', 'That option is missing or disabled.')
        const changed = element.selectedIndex !== option.index
        if (preparing && !changed) return preparedResult(changed, () => element.selectedOptions[0] === option)
        element.selectedIndex = option.index
        element.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
        if (stillCurrent()) element.dispatchEvent(new Event('change', { bubbles: true }))
        if (preparing && (!stillCurrent() || element.selectedOptions[0] !== option)) {
          return fail('not_interactive', 'The site did not retain the requested option. Observe the page again.')
        }
        return preparedResult(changed, () => element.selectedOptions[0] === option)
      }
    }
    return fail('unsupported_element', 'This browser operation does not support the referenced element.')
  }

  return { run }
}
