import { describe, expect, it, vi } from 'vitest'

import {
  isPublicIPv4,
  publicSourceURL,
  selectPublicAddress,
  MAX_RESPONSE_BYTES,
} from '../src/main/agent/deep-research/network'

import {
  extractPublicDocument,
  researchTerms,
  readPublicSources,
  MAX_SOURCES,
  MAX_PARALLEL_READS,
} from '../src/main/agent/deep-research'

const origin = 'https://example.com'
const allowedHosts = ['example.com']

const html = `
<!doctype html>
<title>Research opportunities</title>
<header>
  <p>Unrelated navigation content</p>
</header>
<main>
  <h1>Machine learning internship</h1>
  <p>This internship focuses on Python and artificial
     intelligence research. Applicants should have
     experience with software development.</p>
  <p>The role is based in Paris and has a duration
     of six months. Candidates will contribute to
     machine learning experiments.</p>
  <script>private_script_sentinel</script>
  <div hidden>private_hidden_sentinel</div>
  <form>
    <input value="private_input_sentinel">
  </form>
</main>
<footer>Unrelated footer content</footer>
`

const signal = new AbortController().signal

describe('Public research network safety', () => {
  it('accepts ordinary public IPv4 addresses', () => {
    expect(isPublicIPv4('8.8.8.8')).toBe(true)
    expect(isPublicIPv4('93.184.216.34')).toBe(true)
  })

  it('rejects private and special-use addresses', () => {
    for (const address of [
      '0.0.0.0',
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '198.18.0.1',
      '192.0.2.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPublicIPv4(address)).toBe(false)
    }
  })

  it('rejects mixed public and private DNS results', () => {
    expect(() => selectPublicAddress([
      '8.8.8.8',
      '127.0.0.1',
    ])).toThrow()
  })

  it('accepts an approved HTTPS document', () => {
    expect(publicSourceURL(
      origin + '/jobs',
      allowedHosts,
    )?.href).toBe(origin + '/jobs')
  })

  it('rejects unapproved hosts and private URL data', () => {
    for (const url of [
      'http://example.com/',
      'https://other.example.com/',
      'https://example.com.other.net/',
      'https://example.com:8443/',
      'https://example.com/?token=private',
      'https://example.com/#private',
      'https://user:pass@example.com/',
      'https://example.com/account/',
      'https://example.com/logout',
      'https://127.0.0.1/',
      'https://localhost/',
    ]) {
      expect(publicSourceURL(
        url, allowedHosts,
      )).toBeUndefined()
    }
  })
})

describe('Local research extraction', () => {
  it('extracts the primary document content', () => {
    const document = extractPublicDocument(
      html,
      origin + '/jobs',
      'Python machine learning internship',
    )

    expect(document?.title)
      .toBe('Research opportunities')

    expect(document?.passages.some(
      item => item.text.includes('Python')
    )).toBe(true)
  })

  it('omits common hidden and private form content', () => {
    const document = extractPublicDocument(
      html,
      origin,
      'internship',
    )

    const text = JSON.stringify(document)

    expect(text).not.toContain('private_script_sentinel')
    expect(text).not.toContain('private_hidden_sentinel')
    expect(text).not.toContain('private_input_sentinel')
    expect(text).not.toContain('Unrelated footer')
    expect(text).not.toContain('Unrelated navigation')
  })

  it('ranks relevant passages locally', () => {
    const document = extractPublicDocument(
      html,
      origin,
      'Python artificial intelligence software',
    )

    expect(document?.passages[0]?.text)
      .toContain('Python')

    expect(document?.passages[0]?.score)
      .toBeGreaterThan(0)
  })

  it('normalizes French accents', () => {
    expect(researchTerms(
      'Recherche étudiant ingénieur'
    )).toContain('etudiant')

    expect(researchTerms(
      'Recherche étudiant ingénieur'
    )).toContain('ingenieur')
  })

  it('rejects empty JavaScript application shells', () => {
    expect(extractPublicDocument(
      '<div id="app"></div><script src="/app.js"></script>',
      origin,
      'internship',
    )).toBeUndefined()
  })

  it('bounds document size', () => {
    expect(extractPublicDocument(
      'x'.repeat(MAX_RESPONSE_BYTES + 1),
      origin,
      'test',
    )).toBeUndefined()
  })

  it('detects identical content across different URLs', () => {
    const first = extractPublicDocument(
      html, origin + '/a', 'Python',
    )

    const second = extractPublicDocument(
      html, origin + '/b', 'Python',
    )

    expect(first?.contentHash)
      .toBe(second?.contentHash)
  })
})

describe('Parallel public research', () => {
  it('limits concurrent requests and total sources', async () => {
    let active = 0
    let peak = 0

    const fetcher = vi.fn(async () => {
      active++
      peak = Math.max(peak, active)

      await Promise.resolve()

      active--

      return html
    })

    const result = await readPublicSources({
      urls: Array.from(
        { length: 20 },
        (_, i) => origin + '/page-' + i,
      ),
      allowedHosts,
      query: 'Python',
      signal,
    }, fetcher)

    expect(result.length).toBe(MAX_SOURCES)
    expect(fetcher).toHaveBeenCalledTimes(MAX_SOURCES)

    expect(peak)
      .toBeLessThanOrEqual(MAX_PARALLEL_READS)

    expect(peak).toBeGreaterThan(1)
  })

  it('deduplicates equivalent URLs', async () => {
    const fetcher = vi.fn(async () => html)

    await readPublicSources({
      urls: [
        origin + '/jobs',
        origin + '/jobs',
      ],
      allowedHosts,
      query: 'Python',
      signal,
    }, fetcher)

    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('deduplicates repeated document content', async () => {
    const result = await readPublicSources({
      urls: [
        origin + '/a',
        origin + '/b',
      ],
      allowedHosts,
      query: 'Python',
      signal,
    }, async () => html)

    expect(result.map(item => item.status))
      .toEqual(['read', 'duplicate'])
  })

  it('does not request unapproved hosts', async () => {
    const fetcher = vi.fn(async () => html)

    const result = await readPublicSources({
      urls: ['https://unapproved.example.com/'],
      allowedHosts,
      query: 'Python',
      signal,
    }, fetcher)

    expect(result).toEqual([])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('returns a fallback for unreadable pages', async () => {
    const result = await readPublicSources({
      urls: [origin + '/dynamic'],
      allowedHosts,
      query: 'Python',
      signal,
    }, async () => {
      throw new Error('Unsupported response')
    })

    expect(result[0]?.status).toBe('fallback')
  })

  it('honors cancellation before requesting sources', async () => {
    const controller = new AbortController()
    controller.abort()

    const fetcher = vi.fn(async () => html)

    await expect(readPublicSources({
      urls: [origin + '/jobs'],
      allowedHosts,
      query: 'Python',
      signal: controller.signal,
    }, fetcher)).rejects.toThrow()

    expect(fetcher).not.toHaveBeenCalled()
  })
})
