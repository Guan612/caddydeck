import dgram from 'node:dgram'
import net from 'node:net'
import os from 'node:os'
import type { NetworkInterfaceDTO } from '@/lib/schemas'
import type { FetchFn } from '@/server/providers/dns/types'

const IPV4_ENDPOINTS = [
  'https://4.ipw.cn',
  'https://api4.ipify.org',
  'https://ipv4.icanhazip.com',
]

const IPV6_ENDPOINTS = [
  'https://6.ipw.cn',
  'https://api6.ipify.org',
  'https://ipv6.icanhazip.com',
]

function isUsablePublicIpv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::1') return false
  if (lower.startsWith('fe80:')) return false // link-local
  if (lower.startsWith('fc') || lower.startsWith('fd')) return false // ULA private
  return net.isIPv6(ip)
}

function isUsableIpv4(ip: string): boolean {
  if (!net.isIPv4(ip)) return false
  if (ip.startsWith('127.') || ip.startsWith('169.254.')) return false
  return true
}

export function listNetworkInterfaces(): NetworkInterfaceDTO[] {
  const raw = os.networkInterfaces()
  const result: NetworkInterfaceDTO[] = []

  for (const [name, entries] of Object.entries(raw)) {
    if (!entries) continue
    const ipv4: string[] = []
    const ipv6: string[] = []
    for (const info of entries) {
      if (info.internal) continue
      const addr = info.address.split('%')[0]
      if (info.family === 'IPv4' && isUsableIpv4(addr)) {
        ipv4.push(addr)
      } else if (info.family === 'IPv6' && isUsablePublicIpv6(addr)) {
        ipv6.push(addr)
      }
    }
    if (ipv4.length > 0 || ipv6.length > 0) {
      result.push({ name, ipv4, ipv6 })
    }
  }
  return result
}

const SOURCE_PROBE_V4 = '1.1.1.1'
const SOURCE_PROBE_V6 = '2606:4700:4700::1111'
const SOURCE_PROBE_TTL_MS = 30_000

const sourceProbeCache = new Map<'A' | 'AAAA', { ip: string | null; at: number }>()

/**
 * Ask the kernel which local address it would pick as source address for the
 * given family. `dgram.connect()` only performs a route/source lookup (no packet
 * is sent), so this is cheap, needs no network access and works on all platforms.
 *
 * This is what makes multi-address interfaces deterministic: after an IPv6
 * prefix change the interface still carries the old (deprecated) address, and
 * `os.networkInterfaces()` usually lists it *first*, so always taking `ipv6[0]`
 * pins the rule to the stale address forever.
 */
async function probePreferredSourceAddress(recordType: 'A' | 'AAAA'): Promise<string | null> {
  const cached = sourceProbeCache.get(recordType)
  if (cached && Date.now() - cached.at < SOURCE_PROBE_TTL_MS) return cached.ip

  const ip = await new Promise<string | null>((resolve) => {
    let socket: dgram.Socket | null = null
    let settled = false
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      try {
        socket?.close()
      } catch {
        // socket already closed
      }
      resolve(value)
    }

    const timer = setTimeout(() => finish(null), 1500)
    timer.unref?.()

    try {
      socket = dgram.createSocket(recordType === 'A' ? 'udp4' : 'udp6')
      socket.once('error', () => finish(null))
      socket.connect(53, recordType === 'A' ? SOURCE_PROBE_V4 : SOURCE_PROBE_V6, () => {
        try {
          finish(socket?.address().address.split('%')[0] ?? null)
        } catch {
          finish(null)
        }
      })
    } catch {
      // e.g. EAFNOSUPPORT when the kernel has IPv6 disabled
      finish(null)
    }
  })

  sourceProbeCache.set(recordType, { ip, at: Date.now() })
  return ip
}

/** Expand an IPv6 address into its 8 hextets (lowercase, zero-padded, no brackets). */
function expandIpv6(ip: string): string[] | null {
  const clean = ip.trim().toLowerCase().split('%')[0]
  const halves = clean.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null
  if (tail === null && head.length !== 8) return null
  const missing = 8 - head.length - (tail?.length ?? 0)
  if (missing < 0) return null
  const hextets = [...head, ...Array<string>(missing).fill('0'), ...(tail ?? [])]
  return hextets.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? h.padStart(4, '0') : ''))
}

function sharesIpv6Prefix64(a: string, b: string): boolean {
  const left = expandIpv6(a)
  const right = expandIpv6(b)
  if (!left || !right) return false
  return left.slice(0, 4).join(':') === right.slice(0, 4).join(':')
}

/**
 * Pick the address a rule should publish.
 *
 * For IPv6 we keep only candidates that live in the same /64 as the kernel's
 * default-route source address: after a prefix change the deprecated old
 * address is still on the NIC (and usually listed first), while the address the
 * host actually uses lives in the new prefix. Temporary addresses (Windows) share
 * the stable prefix, so the first candidate in that prefix is preferred.
 */
export function pickInterfaceAddress(
  candidates: string[],
  preferred: string | null,
  recordType: 'A' | 'AAAA',
): string | null {
  if (candidates.length === 0) return null
  if (!preferred) return candidates[0]

  if (recordType === 'A') {
    return candidates.includes(preferred) ? preferred : candidates[0]
  }

  const samePrefix = candidates.filter((ip) => sharesIpv6Prefix64(ip, preferred))
  return samePrefix[0] ?? candidates[0]
}

export interface InterfaceAddressProbe {
  ip: string | null
  candidates: string[]
}

/**
 * Resolve the address a rule should publish from the selected NIC, including the
 * full candidate list so callers can explain misconfigurations to the user.
 */
export async function probeInterfaceAddress(
  interfaceName: string,
  recordType: 'A' | 'AAAA',
): Promise<InterfaceAddressProbe> {
  const found = listNetworkInterfaces().find((i) => i.name === interfaceName)
  const candidates = recordType === 'A' ? (found?.ipv4 ?? []) : (found?.ipv6 ?? [])
  if (candidates.length <= 1) {
    return { ip: candidates[0] ?? null, candidates }
  }
  const preferred = await probePreferredSourceAddress(recordType)
  return { ip: pickInterfaceAddress(candidates, preferred, recordType), candidates }
}

export async function detectPublicIp(
  recordType: 'A' | 'AAAA',
  fetchImpl: FetchFn = globalThis.fetch,
): Promise<string | null> {
  const endpoints = recordType === 'A' ? IPV4_ENDPOINTS : IPV6_ENDPOINTS
  const validator = recordType === 'A' ? net.isIPv4 : net.isIPv6

  for (const url of endpoints) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { 'User-Agent': 'ddns-proxy-dashboard/1.0' },
      })
      if (!res.ok) continue
      const text = (await res.text()).trim()
      if (validator(text)) {
        return text
      }
    } catch {
      // try next fallback endpoint
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

let cachedPublicIp: {
  ipv4: string | null
  ipv6: string | null
  checkedAt: string | null
} = {
  ipv4: null,
  ipv6: null,
  checkedAt: null,
}

let lastRefreshMs = 0

export async function refreshPublicIpSnapshot(
  force = false,
  fetchImpl: FetchFn = globalThis.fetch,
): Promise<{ ipv4: string | null; ipv6: string | null; checkedAt: string | null }> {
  const now = Date.now()
  if (!force && lastRefreshMs > 0 && now - lastRefreshMs < 60_000) {
    return cachedPublicIp
  }

  const [ipv4, ipv6] = await Promise.all([
    detectPublicIp('A', fetchImpl),
    detectPublicIp('AAAA', fetchImpl),
  ])
  lastRefreshMs = now
  cachedPublicIp = {
    ipv4,
    ipv6,
    checkedAt: new Date(now).toISOString(),
  }
  return cachedPublicIp
}

export function getCachedPublicIp() {
  return cachedPublicIp
}
