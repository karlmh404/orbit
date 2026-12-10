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
      .find((node) => eligible(node) && /\b(?:cookies?|tracking|consent|consentement|traceurs?)\b/i.test(label(node) + ' ' + labelText(node)) &&
        !!node.querySelector('button,[role=button],input[type=button]'))
  }

  function rejectsCookies(element: Element, dialog: Element | undefined) {
    return !!dialog?.contains(element) && element instanceof HTMLButtonElement && !element.form &&
      !disabled(element) && eligible(element) &&
      /^(?:reject all(?: cookies)?|decline all(?: cookies)?|necessary cookies only|only necessary cookies|use necessary cookies only|accept only necessary cookies|reject non-essential cookies|essential cookies only|tout refuser|refuser tout|refuser les cookies|refuser tous les cookies|cookies nécessaires uniquement|uniquement les cookies nécessaires|continuer sans accepter)$/i.test(label(element))
  }

  function structuredTypes(deadline: number) {
    const allowed = new Set([
      'JobPosting', 'Article', 'NewsArticle',
      'BlogPosting', 'Product', 'Offer',
      'Organization', 'WebPage', 'SearchResultsPage',
      'FAQPage', 'Event', 'Recipe', 'SoftwareApplication',
      'Course', 'LocalBusiness', 'Restaurant',
      'ItemList', 'CollectionPage',
    ])

    const found = new Set<string>()
    let remaining = 128

    function visit(input: unknown, depth: number) {
      if (
        remaining-- <= 0 ||
        depth > 4 ||
        Date.now() >= deadline ||
        !input ||
        typeof input !== 'object'
      ) return

      if (Array.isArray(input)) {
        for (const item of input.slice(0, 24)) {
          visit(item, depth + 1)
        }
        return
      }

      const object = input as Record<string, unknown>
      const types = Array.isArray(object['@type'])
        ? object['@type'].slice(0, 8)
        : [object['@type']]

      for (const type of types) {
        if (typeof type !== 'string') continue

        const name = type
          .replace('https://schema.org/', '')
          .replace('http://schema.org/', '')

        if (allowed.has(name)) found.add(name)
      }

      visit(object['@graph'], depth + 1)
      visit(object.mainEntity, depth + 1)
      visit(object.itemListElement, depth + 1)
      visit(object.item, depth + 1)
    }

    const scripts = document.querySelectorAll(
      'script[type="application/ld+json"]'
    )

    for (let index = 0;
      index < Math.min(8, scripts.length);
      index++
    ) {
      if (Date.now() >= deadline) break

      const text = scripts[index].textContent ?? ''

      if (!text || text.length > 65536) continue

      try {
        visit(JSON.parse(text), 0)
      } catch {
        // Ignore malformed page metadata.
      }
    }

    return [...found].slice(0, 6)
  }

  function nearestScrollRegion(anchor: Element) {
    let node = anchor.parentElement

    for (
      let depth = 0;
      node && depth < 24;
      depth++, node = node.parentElement
    ) {
      if (
        node === document.body ||
        node === document.documentElement ||
        node === document.scrollingElement
      ) break

      if (!(node instanceof HTMLElement)) continue
      if (!eligible(node)) continue

      if (
        node.matches(
          'textarea,input,select,[contenteditable]'
        )
      ) continue

      if (node.clientHeight < 16 || node.clientWidth < 16) {
        continue
      }

      const style = getComputedStyle(node)

      const vertical =
        /^(auto|scroll|overlay)$/.test(style.overflowY) &&
        node.scrollHeight - node.clientHeight > 2

      const horizontal =
        /^(auto|scroll|overlay)$/.test(style.overflowX) &&
        node.scrollWidth - node.clientWidth > 2

      if (vertical || horizontal) return node
    }

    return undefined
  }

  function scrollPosition(node: HTMLElement) {
    return {
      x: Math.round(node.scrollLeft),
      y: Math.round(node.scrollTop),
      maxX: Math.max(
        0, node.scrollWidth - node.clientWidth
      ),
      maxY: Math.max(
        0, node.scrollHeight - node.clientHeight
      ),
    }
  }

  function describeScrollRegions(
    controls: { ref: string }[],
    deadline: number,
  ) {
    const seen = new Set<Element>()

    const regions: {
      anchorRef: string
      x: number
      y: number
      maxX: number
      maxY: number
    }[] = []

    for (const control of controls.slice(0, 40)) {
      if (
        regions.length >= 4 ||
        Date.now() >= deadline
      ) break

      const id = Number(
        control.ref.slice(prefix.length + 1)
      )

      const entry = entries.get(id)
      const anchor = entry?.element.deref()

      if (!anchor || !eligible(anchor)) continue

      const region = nearestScrollRegion(anchor)

      if (!region || seen.has(region)) continue

      seen.add(region)

      regions.push({
        anchorRef: control.ref,
        ...scrollPosition(region),
      })
    }

    return regions
  }

  function observe(
    agent: boolean,
    focus = '',
    deadline = Date.now() + 1500,
  ) {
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

    // Prefer a real main landmark. An article is used
    // only when there is a single visible article.
    const mains = Array.from(
      root.querySelectorAll('main,[role=main]')
    ).slice(0, 20)

    const articles = Array.from(
      root.querySelectorAll('article')
    ).slice(0, 2)

    const main = mains.find(eligible) ??
      (articles.length === 1 && eligible(articles[0])
        ? articles[0] : undefined)

    const normalized = (value: string) =>
      value.normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()

    const phrase = normalized(focus.slice(0, 160))
    const terms = [...new Set(
      phrase.split(/\s+/).filter(word => word.length > 1)
    )].slice(0, 12)

    const candidates: {
      node: Element
      score: number
      order: number
    }[] = []

    const walker = document.createTreeWalker(
      root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
    )

    let text = ''
    let mainText = ''
    let scanned = 0

    const scanDeadline = Math.min(
      deadline, Date.now() + 1200
    )

    for (
      let node = walker.nextNode();
      node;
      node = walker.nextNode()
    ) {
      scanned++

      if (
        scanned > 12000 ||
        (scanned % 64 === 0 &&
          Date.now() >= scanDeadline)
      ) {
        truncated = true
        break
      }

      if (
        node instanceof Element &&
        node.matches(selector) &&
        eligible(node)
      ) {
        if (candidates.length >= 2000) {
          truncated = true
        } else {
          const controlRole = role(node)
          const controlLabel = normalized(label(node))
          let score = 0

          // Prefer meaningful controls over site chrome.
          if (main?.contains(node)) score += 12

          if (node.closest('nav,header,footer,[role=navigation]')) {
            score -= 10
          }

          if (node.closest('form,[role=form]')) score += 8

          if (
            ['textbox', 'combobox', 'checkbox',
             'radio', 'file'].includes(controlRole)
          ) score += 5

          if (controlRole === 'button') score += 3
          if (prepared.has(node)) score += 20
          if (disabled(node)) score -= 12
          if (!controlLabel) score -= 8

          if (cookie?.contains(node)) score += 30

          if (
            node.closest(
              'dialog[open],[role=dialog],[aria-modal=true]'
            )
          ) score += 15

          // Targeted discovery: literal label matching,
          // never model-generated CSS or JavaScript.
          if (phrase) {
            if (controlLabel === phrase) score += 150
            else if (controlLabel.includes(phrase)) score += 100

            for (const term of terms) {
              if (controlLabel.split(' ').includes(term)) {
                score += 12
              }
            }
          }

          candidates.push({
            node,
            score,
            order: scanned,
          })
        }
      }

      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement

        if (
          !parent ||
          parent.closest(
            'script,style,noscript,template,textarea,input,[contenteditable],select'
          ) ||
          !eligible(parent)
        ) continue

        const part = tidy(node.textContent ?? '', 4000)
        if (!part) continue

        if (text.length < 4000) {
          text += (text ? ' ' : '') +
            part.slice(0, 4000 - text.length)
        } else {
          truncated = true
        }

        if (main?.contains(parent)) {
          if (mainText.length < 4000) {
            mainText += (mainText ? ' ' : '') +
              part.slice(0, 4000 - mainText.length)
          } else {
            truncated = true
          }
        }
      }
    }

    // Keep document order for simple pages.
    // Rank crowded pages and focused observations.
    if (phrase || ((agent || focus) && candidates.length > 40)) {
      candidates.sort((a, b) =>
        b.score - a.score || a.order - b.order
      )
    }

    if (candidates.length > 40) truncated = true

    for (const { node } of candidates.slice(0, 40)) {
      let options: string[] | undefined

      if (node instanceof HTMLSelectElement) {
        const count = Math.min(
          12, optionBudget, node.options.length
        )

        options = Array.from(
          { length: count },
          (_, index) => tidy(node.options[index].label, 120)
        )

        optionBudget -= count

        if (count < node.options.length) {
          truncated = true
        }
      }

      const interactionType = interaction(node)

      elements.push({
        ref: reference(node),
        role: role(node),
        label: label(node),
        disabled: disabled(node),
        options,
        interaction: interactionType,
        destination:
          agent &&
          node instanceof HTMLAnchorElement &&
          interactionType === 'link'
            ? node.href.slice(0, 2048)
            : undefined,
        preparationMatches:
          agent ? prepared.get(node)?.() : undefined,
      })
    }

    // Preserve simple-page evidence. On long pages,
    // prioritize the actual main content over navigation.
    if (
      agent &&
      text.length >= 3200 &&
      mainText.length >= 80
    ) {
      text = mainText
      truncated = true
    }

    return {
      schemaTypes: agent && focus && !obstacle
        ? structuredTypes(
          Math.min(deadline, Date.now() + 80)
        )
        : undefined,
      title: document.title.slice(0, 180), url: location.href.slice(0, 8192),
      text: text.slice(0, 4000), elements, intervention, obstacle, scrollRegions: agent && !obstacle
          ? describeScrollRegions(
            elements,
            Math.min(deadline, Date.now() + 100)
          )
          : undefined,
        position: { x: scrollX, y: scrollY }, truncated: truncated || text.length >= 4000 }
  }

  const fail = (code: string, message: string) => ({ ok: false, error: { code, message } })
  const ok = (value: unknown) => ({ ok: true, value })

  let nativeReceipt = {
    pressed: false,
    released: false,
    clicked: false,
  }

  let nativeReceiptCleanup: (() => void) | undefined

  function armNativeClickReceipt(target: Element) {
    nativeReceiptCleanup?.()

    nativeReceipt = {
      pressed: false,
      released: false,
      clicked: false,
    }

    const controller = new AbortController()

    const listener = (event: Event) => {
      if (
        !event.isTrusted ||
        !event.composedPath().includes(target)
      ) return

      if (event.type === 'mousedown') {
        nativeReceipt.pressed = true
      }

      if (event.type === 'mouseup') {
        nativeReceipt.released = true
      }

      if (event.type === 'click') {
        nativeReceipt.clicked = true
      }
    }

    for (const type of [
      'mousedown', 'mouseup', 'click',
    ]) {
      window.addEventListener(type, listener, {
        capture: true,
        signal: controller.signal,
      })
    }

    const timer = window.setTimeout(
      () => controller.abort(),
      3000,
    )

    nativeReceiptCleanup = () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }

  function takeNativeClickReceipt() {
    nativeReceiptCleanup?.()
    nativeReceiptCleanup = undefined

    const receipt = { ...nativeReceipt }

    nativeReceipt = {
      pressed: false,
      released: false,
      clicked: false,
    }

    return receipt
  }

  function run(action: string, payload: {
    nativeClick?: 'prepare' | 'verify';
    nativeType?: 'prepare' | 'verify' | 'finish'; focus?: string; ref?: string; text?: string; label?: string; x?: number; y?: number; attachment?: {
    origin: string
    name: string
    base64: string
    size: number
  }; agent?: 'application_attachment' | 'application_prepare' | 'observe' | 'cookie_reject' | 'prepare' | 'toggle' | 'link' | 'fixture' | 'approved' }, deadline: number) {
    if (Date.now() >= deadline) return fail('timeout', 'The browser operation timed out.')
    if (action === 'observe') {
      return ok(observe(
        payload.agent === 'observe',
        payload.focus ?? '',
        deadline,
      ))
    }
    if (action === 'scroll') {
      const dx = payload.x ?? 0
      const dy = payload.y ?? 0

      if (
        !Number.isInteger(dx) ||
        !Number.isInteger(dy) ||
        Math.abs(dx) > 4000 ||
        Math.abs(dy) > 4000
      ) {
        return fail(
          'invalid_arguments',
          'Invalid scroll distance.'
        )
      }

      if (payload.ref) {
        if (!payload.ref.startsWith(`${prefix}:`)) {
          return fail(
            'stale_reference',
            'The scroll anchor belongs to another page.'
          )
        }

        const entry = entries.get(
          Number(payload.ref.slice(prefix.length + 1))
        )

        const anchor = entry?.element.deref()

        if (
          !anchor ||
          !eligible(anchor) ||
          !anchor.matches(selector) ||
          semantics(anchor) !== entry?.semantics
        ) {
          return fail(
            'stale_reference',
            'The scroll anchor changed. Observe again.'
          )
        }

        const region = nearestScrollRegion(anchor)

        if (!region) {
          return fail(
            'not_interactive',
            'No scrollable ancestor exists for this control.'
          )
        }

        const before = scrollPosition(region)

        const style = getComputedStyle(region)

        const horizontal =
          /^(auto|scroll|overlay)$/.test(style.overflowX)

        const vertical =
          /^(auto|scroll|overlay)$/.test(style.overflowY)

        region.scrollBy({
          left: horizontal ? dx : 0,
          top: vertical ? dy : 0,
          behavior: 'instant',
        })

        const after = scrollPosition(region)

        return ok({
          x: after.x,
          y: after.y,
          moved:
            before.x !== after.x ||
            before.y !== after.y,
          region: 'nested',
        })
      }

      const beforeX = window.scrollX
      const beforeY = window.scrollY

      window.scrollBy({
        left: dx,
        top: dy,
        behavior: 'instant',
      })

      return ok({
        x: window.scrollX,
        y: window.scrollY,
        moved:
          beforeX !== window.scrollX ||
          beforeY !== window.scrollY,
        region: 'document',
      })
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
        if (payload.nativeClick !== 'verify') {
          element.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: 'instant',
          })
        }
        if (!stillCurrent()) return fail('stale_reference', 'The referenced element changed while scrolling.')
        const box = element.getBoundingClientRect()
        const left = Math.max(0, box.left), top = Math.max(0, box.top)
        const right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom)
        const hit = right > left && bottom > top ? document.elementFromPoint((left + right) / 2, (top + bottom) / 2) : null
        if (!hit || !element.contains(hit)) return fail('not_interactive', 'The referenced element is covered or outside the viewport.')
        if (payload.nativeClick) {
          if (!eligible(element) || disabled(element)) {
            return fail(
              'not_interactive',
              'The target became hidden or disabled.'
            )
          }

          const x = payload.nativeClick === 'verify'
            ? payload.x : (left + right) / 2

          const y = payload.nativeClick === 'verify'
            ? payload.y : (top + bottom) / 2

          if (
            typeof x !== 'number' ||
            typeof y !== 'number' ||
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < left || x >= right ||
            y < top || y >= bottom
          ) {
            return fail(
              'stale_reference',
              'The target moved before native input.'
            )
          }

          const currentHit = document.elementFromPoint(x, y)

          if (!currentHit || !element.contains(currentHit)) {
            return fail(
              'not_interactive',
              'The native click target is covered.'
            )
          }

          if (payload.nativeClick === 'verify') {
            armNativeClickReceipt(element)
          }

          return ok({ ref, x, y })
        }

        if (payload.agent === 'link' && element instanceof HTMLAnchorElement) {
          location.assign(element.href)
        } else element.click()
        return ok({ ref })
      }
      case 'type': {
        const text = payload.text ?? ''

        const supportsNativeText =
          element instanceof HTMLTextAreaElement ||
          (
            element instanceof HTMLInputElement &&
            ['text', 'search', 'url'].includes(element.type)
          )

        if (
          payload.nativeType &&
          payload.agent === 'prepare' &&
          supportsNativeText
        ) {
          if (element.readOnly || disabled(element)) {
            return fail(
              'not_interactive',
              'The field is read-only or disabled.'
            )
          }

          if (payload.nativeType === 'finish') {
            if (!stillCurrent() || element.value !== text) {
              return fail(
                'not_interactive',
                'Native input was not retained. Observe the page again.'
              )
            }

            // Chromium generated the input event.
            // Retain the existing change notification
            // for compatibility with ordinary forms.
            element.dispatchEvent(new Event('change', {
              bubbles: true,
            }))

            if (!stillCurrent() || element.value !== text) {
              return fail(
                'not_interactive',
                'The field changed during verification.'
              )
            }

            return preparedResult(
              true,
              () => element.value === text,
            )
          }

          if (payload.nativeType === 'prepare') {
            if (element.value === text) {
              return preparedResult(
                false,
                () => element.value === text,
              )
            }

            if (
              element.maxLength >= 0 &&
              text.length > element.maxLength
            ) {
              return fail(
                'invalid_arguments',
                'The requested text exceeds the field limit.'
              )
            }

            element.scrollIntoView({
              block: 'center',
              inline: 'nearest',
              behavior: 'instant',
            })

            if (!stillCurrent() || !eligible(element)) {
              return fail(
                'stale_reference',
                'The field changed while scrolling.'
              )
            }

            element.focus({ preventScroll: true })

            if (
              !stillCurrent() ||
              document.activeElement !== element ||
              disabled(element) ||
              element.readOnly
            ) {
              return fail(
                'not_interactive',
                'The website redirected focus or changed the field.'
              )
            }

            element.setSelectionRange(
              0,
              element.value.length,
            )

            prepared.delete(element)
          }

          if (
            !stillCurrent() ||
            !eligible(element) ||
            document.activeElement !== element ||
            disabled(element) ||
            element.readOnly ||
            element.selectionStart !== 0 ||
            element.selectionEnd !== element.value.length
          ) {
            return fail(
              'stale_reference',
              'The field or text selection changed.'
            )
          }

          // Internal response only. Do not expose
          // the existing private field value.
          return ok({ ref, nativeText: true })
        }

        // Unsupported control types retain the original
        // preparation implementation.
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

  return { run, takeNativeClickReceipt }
}
