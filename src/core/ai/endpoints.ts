import type { ProviderKind } from './types'

const EXPLICIT_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const BLOCKED_HOSTS = new Set([
  '0.0.0.0',
  'metadata',
  'metadata.google.internal',
  'metadata.google',
  'instance-data',
])

function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase()
  if (lower.startsWith('[') && lower.endsWith(']')) return lower
  return lower.replace(/\.+$/, '')
}

function extractRawHost(rawUrl: string): string | null {
  const schemeSep = rawUrl.indexOf('://')
  if (schemeSep === -1) return null
  const afterScheme = rawUrl.slice(schemeSep + 3)
  const authorityEnd = afterScheme.search(/[/?#\\]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (!authority) return null
  const atIdx = authority.lastIndexOf('@')
  const hostPort = atIdx === -1 ? authority : authority.slice(atIdx + 1)
  if (hostPort.startsWith('[')) {
    const closeIdx = hostPort.indexOf(']')
    return closeIdx === -1 ? null : hostPort.slice(0, closeIdx + 1)
  }
  const colonIdx = hostPort.indexOf(':')
  return colonIdx === -1 ? hostPort : hostPort.slice(0, colonIdx)
}

function parseCanonicalIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums: number[] = []
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    nums.push(n)
  }
  return nums as [number, number, number, number]
}

function parseNumericIpv4Part(part: string): number | null {
  let value: number
  if (/^0x[0-9a-f]+$/i.test(part)) {
    value = Number.parseInt(part, 16)
  } else if (/^0[0-7]+$/.test(part)) {
    value = Number.parseInt(part, 8)
  } else if (/^(?:0|[1-9]\d*)$/.test(part)) {
    value = Number(part)
  } else {
    return null
  }
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null
  return value
}

function parseFlexibleIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length < 1 || parts.length > 4) return null
  const nums: number[] = []
  for (const part of parts) {
    const parsed = parseNumericIpv4Part(part)
    if (parsed === null) return null
    nums.push(parsed)
  }
  if (nums.length === 1) {
    const a = nums[0]
    return [(a >>> 24) & 0xff, (a >>> 16) & 0xff, (a >>> 8) & 0xff, a & 0xff]
  }
  if (nums.length === 2) {
    const [a, b] = nums
    if (a > 255 || b > 0xffffff) return null
    return [a, (b >>> 16) & 0xff, (b >>> 8) & 0xff, b & 0xff]
  }
  if (nums.length === 3) {
    const [a, b, c] = nums
    if (a > 255 || b > 255 || c > 0xffff) return null
    return [a, b, (c >>> 8) & 0xff, c & 0xff]
  }
  const [a, b, c, d] = nums
  if (a > 255 || b > 255 || c > 255 || d > 255) return null
  return [a, b, c, d]
}

function isBlockedIpv4([a, b, c]: [number, number, number, number]): boolean {
  // Block 0.0.0.0/8 (unspecified), 10.0.0.0/8 (RFC1918), 100.64.0.0/10 (CGNAT / Alibaba metadata),
  // 127.0.0.0/8 (loopback), 169.254.0.0/16 (link-local / cloud metadata), 172.16.0.0/12 (RFC1918),
  // 192.0.0.0/24 (IETF protocol assignments), 192.168.0.0/16 (RFC1918), 198.18.0.0/15 (benchmarking),
  // 224.0.0.0/4 (multicast), and 240.0.0.0/4 (reserved / broadcast).
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

function parseIpv6(input: string): { hextets: Uint16Array; hasZone: boolean } | null {
  let addr = input.trim().toLowerCase()
  if (addr.startsWith('[') || addr.endsWith(']')) {
    if (!addr.startsWith('[') || !addr.endsWith(']')) return null
    addr = addr.slice(1, -1)
  }
  const zoneIdx = addr.indexOf('%')
  const hasZone = zoneIdx !== -1
  if (hasZone) {
    addr = addr.slice(0, zoneIdx)
  }
  if (!addr) return null

  const dcParts = addr.split('::')
  if (dcParts.length > 2) return null
  const hasDoubleColon = dcParts.length === 2
  const leftTokens = dcParts[0] === '' ? [] : dcParts[0].split(':')
  const rightTokens = hasDoubleColon && dcParts[1] !== '' ? dcParts[1].split(':') : []

  let embeddedIpv4: [number, number, number, number] | null = null
  const tailBucket = hasDoubleColon ? rightTokens : leftTokens
  if (tailBucket.length > 0 && tailBucket[tailBucket.length - 1].includes('.')) {
    const ipv4Token = tailBucket.pop()!
    embeddedIpv4 = parseCanonicalIpv4(ipv4Token)
    if (!embeddedIpv4) return null
  }

  const targetHextets = embeddedIpv4 ? 6 : 8
  if (hasDoubleColon) {
    if (leftTokens.length + rightTokens.length >= targetHextets) return null
  } else if (leftTokens.length !== targetHextets || rightTokens.length !== 0) {
    return null
  }

  const parseHextet = (token: string): number | null => {
    if (!/^[0-9a-f]{1,4}$/i.test(token)) return null
    return Number.parseInt(token, 16)
  }

  const hextets = new Uint16Array(8)
  let idx = 0
  for (const token of leftTokens) {
    const h = parseHextet(token)
    if (h === null) return null
    hextets[idx++] = h
  }
  const zeroFill = targetHextets - leftTokens.length - rightTokens.length
  idx += zeroFill
  for (const token of rightTokens) {
    const h = parseHextet(token)
    if (h === null) return null
    hextets[idx++] = h
  }
  if (embeddedIpv4) {
    hextets[idx++] = (embeddedIpv4[0] << 8) | embeddedIpv4[1]
    hextets[idx++] = (embeddedIpv4[2] << 8) | embeddedIpv4[3]
  }
  return { hextets, hasZone }
}

function hextetsToIpv4(hi: number, lo: number): [number, number, number, number] {
  return [(hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff]
}

function isBlockedIpv6(h: Uint16Array, hasZone: boolean): boolean {
  if (hasZone) return true
  // Unspecified (::) and Loopback (::1)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0 &&
    h[6] === 0 &&
    (h[7] === 0 || h[7] === 1)
  ) {
    return true
  }
  // IPv4-mapped (::ffff:0:0/96)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isBlockedIpv4(hextetsToIpv4(h[6], h[7]))
  }
  // IPv4-translated (::ffff:0:0:0/96)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return isBlockedIpv4(hextetsToIpv4(h[6], h[7]))
  }
  // Deprecated IPv4-compatible (::/96)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return true
  }
  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 0x0001)
  ) {
    return isBlockedIpv4(hextetsToIpv4(h[6], h[7]))
  }
  // 6to4 (2002::/16) carrying embedded IPv4 in h[1], h[2]
  if (h[0] === 0x2002) {
    return isBlockedIpv4(hextetsToIpv4(h[1], h[2]))
  }
  // Link-local (fe80::/10) and deprecated site-local (fec0::/10)
  if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) return true
  // Unique local addresses (fc00::/7)
  if ((h[0] & 0xfe00) === 0xfc00) return true
  // Multicast (ff00::/8)
  if ((h[0] & 0xff00) === 0xff00) return true
  // Discard-only (100::/64)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true
  return false
}

export function isBlockedIpAddress(ip: string): boolean {
  const norm = normalizeHostname(ip)
  if (!norm) return false
  const ipv6 = parseIpv6(norm)
  if (ipv6) {
    return isBlockedIpv6(ipv6.hextets, ipv6.hasZone)
  }
  const ipv4 = parseFlexibleIpv4(norm)
  if (ipv4) {
    // Reject non-canonical IPv4 encodings (integer, hex, octal, shorthand) outright.
    if (parseCanonicalIpv4(norm) === null) return true
    return isBlockedIpv4(ipv4)
  }
  return false
}

function isBlockedPrivateOrMetadataHost(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (!host) return true
  if (BLOCKED_HOSTS.has(host)) return true
  if (
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.endsWith('.localhost')
  ) {
    return true
  }
  return isBlockedIpAddress(host)
}

export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  return EXPLICIT_LOOPBACK_HOSTS.has(host)
}

export function validateEndpointUrl(
  rawUrl: string,
  kind: ProviderKind,
): { ok: true; normalizedUrl: string; isLocal: boolean } | { ok: false; message: string } {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return { ok: false, message: 'Enter an explicit provider base URL.' }
  }
  const rawHost = extractRawHost(trimmed)
  const normRawHost = rawHost ? normalizeHostname(rawHost) : null
  if (normRawHost) {
    // Reject obfuscated/non-canonical IPv4 encodings before URL normalization turns them into 127.0.0.1.
    if (parseFlexibleIpv4(normRawHost) !== null && parseCanonicalIpv4(normRawHost) === null) {
      return {
        ok: false,
        message: 'Internal, private-network, and cloud metadata endpoints are blocked.',
      }
    }
    if (
      normRawHost.startsWith('[') &&
      normRawHost.endsWith(']') &&
      normRawHost !== '[::1]' &&
      isBlockedIpAddress(normRawHost)
    ) {
      return {
        ok: false,
        message: 'Internal, private-network, and cloud metadata endpoints are blocked.',
      }
    }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: 'Enter a valid URL (for example https://api.openai.com/v1).' }
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      message: 'Do not embed credentials inside the endpoint URL. Use the API key field.',
    }
  }
  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      message: 'Endpoint base URLs must not contain query parameters or fragments.',
    }
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'https:' && protocol !== 'http:') {
    return { ok: false, message: 'Only HTTPS (or local HTTP for local servers) is permitted.' }
  }
  const hostname = normalizeHostname(parsed.hostname)
  if (!hostname) {
    return { ok: false, message: 'Endpoint URL must include a hostname.' }
  }
  const local =
    isLoopbackHost(hostname) && (normRawHost === null || isLoopbackHost(normRawHost))
  if (!local && isBlockedPrivateOrMetadataHost(hostname)) {
    return {
      ok: false,
      message: 'Internal, private-network, and cloud metadata endpoints are blocked.',
    }
  }
  if (kind === 'ollama' || kind === 'lmstudio') {
    if (!local) {
      return {
        ok: false,
        message: 'Local providers (Ollama / LM Studio) must target localhost, 127.0.0.1, or [::1].',
      }
    }
  } else if (protocol === 'http:' && !local) {
    return {
      ok: false,
      message: 'Remote providers require HTTPS. Plain HTTP is allowed only for localhost/127.0.0.1/[::1].',
    }
  }
  if (!hostname.startsWith('[') && parsed.hostname !== hostname) {
    parsed.hostname = hostname
  }
  // Normalize by removing trailing slash so endpoint joining is predictable.
  const normalizedUrl = parsed.toString().replace(/\/+$/, '')
  return { ok: true, normalizedUrl, isLocal: local }
}
