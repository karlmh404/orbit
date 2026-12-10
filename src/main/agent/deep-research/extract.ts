import { parse } from 'parse5'
import { createHash } from 'node:crypto'
import { clean } from '../redact'

import { MAX_RESPONSE_BYTES } from './network'

interface HtmlNode {
  nodeName: string
  tagName?: string
  value?: string

  attrs?: {
    name: string
    value: string
  }[]

  childNodes?: HtmlNode[]
}

export interface ResearchPassage {
  text: string
  score: number
}

export interface PublicDocument {
  url: string
  title: string
  contentHash: string
  passages: ResearchPassage[]
  extractedCharacters: number
  truncated: boolean
}

const excluded = new Set([
  'script', 'style', 'noscript',
  'template', 'svg', 'canvas',
  'iframe', 'object', 'embed',
  'nav', 'footer', 'header',
  'form', 'input', 'textarea',
  'select', 'button', 'dialog',
])

const blocks = new Set([
  'p', 'div', 'section', 'article',
  'main', 'li', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'tr', 'td', 'th', 'pre', 'br',
])

function attr(node: HtmlNode, name: string) {
  return node.attrs?.find(
    item => item.name === name
  )?.value
}

function hidden(node: HtmlNode) {
  const role = attr(node, 'role')

  return (
    excluded.has(node.tagName ?? '') ||
    attr(node, 'hidden') !== undefined ||
    attr(node, 'aria-hidden') === 'true' ||
    ['navigation', 'dialog', 'banner',
      'contentinfo'].includes(role ?? '') ||
    /display\s*:\s*none|visibility\s*:\s*hidden/i
      .test(attr(node, 'style') ?? '')
  )
}

function findNode(
  root: HtmlNode,
  predicate: (node: HtmlNode) => boolean,
): HtmlNode | undefined {
  const stack = [root]

  let scanned = 0

  while (stack.length && scanned++ < 25000) {
    const node = stack.pop()!

    if (hidden(node)) continue
    if (predicate(node)) return node

    const children = node.childNodes ?? []

    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i])
    }
  }

  return undefined
}

function words(value: string) {
  return value.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
}

const commonWords = new Set([
  'the', 'and', 'for', 'with',
  'this', 'that', 'from', 'find',
  'what', 'about', 'are',
  'les', 'des', 'une', 'dans',
  'pour', 'avec', 'sur', 'est',
  'trouver', 'rechercher',
])

export function researchTerms(query: string) {
  return [...new Set(
    words(query.slice(0, 4000))
      .filter(word =>
        word.length >= 2 &&
        !commonWords.has(word)
      )
  )].slice(0, 32)
}

function relevance(
  text: string,
  terms: string[],
) {
  const tokens = new Set(words(text))

  let matches = 0

  for (const term of terms) {
    if (tokens.has(term)) matches++
  }

  return matches
}

export function extractPublicDocument(
  html: string,
  url: string,
  query: string,
): PublicDocument | undefined {
  if (
    Buffer.byteLength(html, 'utf8') >
    MAX_RESPONSE_BYTES
  ) return

  const root: HtmlNode = parse(html)

  const titleNode = findNode(
    root, node => node.tagName === 'title'
  )

  const title = clean(
    titleNode?.childNodes
      ?.map(node => node.value ?? '')
      .join('') ?? '',
    150,
  )

  const main = findNode(
    root,
    node =>
      node.tagName === 'main' ||
      attr(node, 'role') === 'main',
  )

  const article = main ?? findNode(
    root, node => node.tagName === 'article',
  )

  const body = article ?? findNode(
    root, node => node.tagName === 'body',
  )

  if (!body) return

  const paragraphs: string[] = []
  const seen = new Set<string>()

  let text = ''
  let scanned = 0
  let truncated = false

  function flush() {
    const paragraph = clean(text, 800)
    text = ''

    if (
      paragraph.length < 20 ||
      paragraph.includes('[redacted]')
    ) return

    const key = paragraph
      .toLowerCase()
      .replace(/\s+/g, ' ')

    if (seen.has(key)) return

    seen.add(key)
    paragraphs.push(paragraph)
  }

  const stack: {
    node: HtmlNode
    exit?: boolean
  }[] = [{ node: body }]

  while (stack.length) {
    if (
      scanned++ >= 25000 ||
      paragraphs.length >= 120
    ) {
      truncated = true
      break
    }

    const { node, exit } = stack.pop()!

    if (exit) {
      flush()
      continue
    }

    if (hidden(node)) continue

    if (node.nodeName === '#text') {
      text += node.value ?? ''

      if (text.length > 1600) {
        truncated = true
        flush()
      }

      continue
    }

    const block = blocks.has(
      node.tagName ?? ''
    )

    if (block) {
      flush()
      stack.push({ node, exit: true })
    }

    const children = node.childNodes ?? []

    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i] })
    }
  }

  if (paragraphs.length < 120) flush()

  const fullText = paragraphs.join('\n')

  // Very short documents may be JS app shells
  // or incomplete static content.
  if (fullText.length < 100) return

  const terms = researchTerms(query)

  const passages = paragraphs
    .map((text, index) => ({
      text,
      index,
      score: relevance(text, terms),
    }))
    .sort((a, b) =>
      b.score - a.score ||
      a.index - b.index
    )
    .slice(0, 8)
    .map(({ text, score }) => ({
      text,
      score,
    }))

  const contentHash = createHash('sha256')
    .update(
      fullText.toLowerCase()
        .replace(/\s+/g, ' ')
    )
    .digest('hex')

  return {
    url,
    title,
    contentHash,
    passages,
    extractedCharacters: fullText.length,
    truncated,
  }
}
