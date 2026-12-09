/** Serialized into a Chromium isolated world. Keep this function self-contained. */
export function createPageWorld(prefix: string) {
  const selector = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only],[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=combobox],[role=textbox]'
  const ids = new WeakMap<Element, number>()
  const entries = new Map<number, { element: WeakRef<Element>; semantics: string }>()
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
  const semantics = (element: Element) => JSON.stringify([
    element.localName, role(element), label(element), element.getAttribute('type'),
    element.id, element.getAttribute('name'), element.getAttribute('href'),
    element.getAttribute('formaction'), element.closest('form')?.getAttribute('action'),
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

  function observe() {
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
        elements.push({ ref: reference(node), role: role(node), label: label(node), disabled: disabled(node), options })
      }
      if (node.nodeType === Node.TEXT_NODE && text.length < 4000) {
        const parent = node.parentElement
        if (!parent || parent.closest('script,style,noscript,template,textarea,input,[contenteditable],select') || !eligible(parent)) continue
        const part = tidy(node.textContent ?? '', 4000 - text.length)
        if (part) text += (text ? ' ' : '') + part
      }
    }
    return { title: document.title.slice(0, 180), url: location.href.slice(0, 8192),
      text: text.slice(0, 4000), elements, truncated: truncated || text.length >= 4000 }
  }

  const fail = (code: string, message: string) => ({ ok: false, error: { code, message } })
  const ok = (value: unknown) => ({ ok: true, value })

  function run(action: string, payload: { ref?: string; text?: string; label?: string; x?: number; y?: number }, deadline: number) {
    if (Date.now() >= deadline) return fail('timeout', 'The browser operation timed out.')
    if (action === 'observe') return ok(observe())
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
        element.click()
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
          setValue?.call(element, text)
          if (element.value !== text) {
            setValue?.call(element, previous)
            return fail('invalid_arguments', 'The text is invalid for this input type.')
          }
          element.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
          if (stillCurrent()) element.dispatchEvent(new Event('change', { bubbles: true }))
          return ok({ ref })
        }
        if (element instanceof HTMLElement && element.isContentEditable) {
          element.focus({ preventScroll: true })
          if (!stillCurrent()) return fail('stale_reference', 'The referenced editor changed when focused.')
          element.textContent = text
          element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
          return ok({ ref })
        }
        break
      }
      case 'select': {
        if (!(element instanceof HTMLSelectElement) || element.multiple) break
        const matches = Array.from(element.options).filter((option) => tidy(option.label, 120) === payload.label)
        if (matches.length > 1) return fail('ambiguous_option', 'Multiple options have that label.')
        const option = matches[0]
        if (!option || option.disabled || option.closest('optgroup[disabled]')) return fail('not_interactive', 'That option is missing or disabled.')
        element.selectedIndex = option.index
        element.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
        if (stillCurrent()) element.dispatchEvent(new Event('change', { bubbles: true }))
        return ok({ ref })
      }
    }
    return fail('unsupported_element', 'This browser operation does not support the referenced element.')
  }

  return { run }
}
