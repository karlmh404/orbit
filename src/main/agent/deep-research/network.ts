import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP } from 'node:net'
import { checkServerIdentity } from 'node:tls'

export const MAX_RESPONSE_BYTES = 512 * 1024
export const SOURCE_TIMEOUT = 8000

export function isPublicIPv4(address: string) {
  if (isIP(address) !== 4) return false

  const [a, b, c] = address.split('.').map(Number)

  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  ) return false

  return true
}

export function publicSourceURL(
  raw: string,
  allowedHosts: readonly string[],
): URL | undefined {
  try {
    const url = new URL(raw)

    // Conservative initial scope:
    // public HTTPS documents, no arbitrary query data,
    // fragments, credentials or unusual ports.
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      url.href.length > 2048
    ) return

    const host = url.hostname

    if (
      !/^[a-z0-9.-]+$/.test(host) ||
      !host.includes('.') ||
      host.endsWith('.') ||
      isIP(host) ||
      /\.(local|localhost|internal|test|invalid|onion|example)$/
        .test(host)
    ) return

    // Exact host matching, not suffix matching.
    if (!allowedHosts.some(item =>
      item.toLowerCase() === host
    )) return

    const path = decodeURIComponent(url.pathname)

    if (
      /(?:^|\/)(?:logout|signout|sign-out|delete|remove|checkout|payment|purchase|account|admin|unsubscribe|login|oauth|auth)(?:\/|$)/i
        .test(path)
    ) return

    return url

  } catch {
    return
  }
}

function cancellable<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)

    signal.addEventListener('abort', abort, {
      once: true,
    })

    work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', abort)
    })

    if (signal.aborted) abort()
  })
}

export function selectPublicAddress(
  addresses: readonly string[],
) {
  // Reject mixed public/private DNS results.
  // V1 deliberately supports IPv4 only.
  if (
    !addresses.length ||
    addresses.some(address =>
      !isPublicIPv4(address)
    )
  ) {
    throw new Error('Public address validation failed.')
  }

  return addresses[0]
}

export async function fetchPublicHTML(
  raw: string,
  allowedHosts: readonly string[],
  parentSignal: AbortSignal,
): Promise<string> {
  parentSignal.throwIfAborted()

  const url = publicSourceURL(raw, allowedHosts)

  if (!url) {
    throw new Error('Source outside approved scope.')
  }

  const signal = AbortSignal.any([
    parentSignal,
    AbortSignal.timeout(SOURCE_TIMEOUT),
  ])

  const addresses = await cancellable(
    lookup(url.hostname, {
      family: 4,
      all: true,
    }),
    signal,
  )

  signal.throwIfAborted()

  const address = selectPublicAddress(
    addresses.map(item => item.address)
  )

  // Connect directly to the validated IP, avoiding
  // a second DNS lookup during the HTTPS request.
  // TLS identity still belongs to the original host.
  return new Promise<string>((resolve, reject) => {
    const req = request({
      hostname: address,
      port: 443,
      servername: url.hostname,
      path: url.pathname,
      method: 'GET',
      agent: false,
      signal,
      rejectUnauthorized: true,

      checkServerIdentity: (_host, certificate) =>
        checkServerIdentity(
          url.hostname,
          certificate,
        ),

      maxHeaderSize: 16 * 1024,

      headers: {
        Host: url.hostname,
        'User-Agent': 'Orbit Public Research Reader/1.0',
        Accept: 'text/html',
        'Accept-Encoding': 'identity',
        Connection: 'close',
      },

    }, res => {
      res.on('error', reject)

      res.on('aborted', () => {
        reject(new Error('Source response interrupted.'))
      })

      const fail = (message: string) => {
        reject(new Error(message))
        res.destroy()
      }

      // Never automatically follow a redirect.
      if (
        !res.statusCode ||
        res.statusCode < 200 ||
        res.statusCode >= 300
      ) {
        fail('Source requires browser fallback.')
        return
      }

      const contentType = String(
        res.headers['content-type'] ?? ''
      )

      if (
        contentType.split(';')[0]
          .trim().toLowerCase() !== 'text/html'
      ) {
        fail('Unsupported source content type.')
        return
      }

      const charset = contentType.match(
        /charset\s*=\s*["']?([^;"'\s]+)/i
      )?.[1]?.toLowerCase()

      if (
        charset &&
        !['utf-8', 'utf8', 'us-ascii'].includes(charset)
      ) {
        fail('Unsupported source character encoding.')
        return
      }

      const encoding = String(
        res.headers['content-encoding'] ?? 'identity'
      ).toLowerCase()

      if (encoding !== 'identity') {
        fail('Compressed source requires browser fallback.')
        return
      }

      if (
        Number(res.headers['content-length'] ?? 0) >
        MAX_RESPONSE_BYTES
      ) {
        fail('Source exceeds the response limit.')
        return
      }

      const chunks: Buffer[] = []

      let size = 0

      res.on('data', (value: Buffer | string) => {
        const chunk = Buffer.isBuffer(value)
          ? value : Buffer.from(value)

        size += chunk.length

        if (size > MAX_RESPONSE_BYTES) {
          fail('Source exceeds the response limit.')
          return
        }

        chunks.push(chunk)
      })

      res.on('end', () => {
        try {
          signal.throwIfAborted()

          const text = new TextDecoder('utf-8', {
            fatal: true,
          }).decode(Buffer.concat(chunks))

          resolve(text)

        } catch (error) {
          reject(error)
        }
      })
    })

    req.on('error', reject)
    req.end()
  })
}
