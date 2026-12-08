import dgram from 'node:dgram'
import net from 'node:net'
import os from 'node:os'
import type { NetworkInterfaceDTO } from '@/lib/schemas'
import { getConfig } from '@/server/config'
import type { FetchFn } from '@/server/providers/dns/types'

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

function isGlobalIpv4(ip: string): boolean {
  if (!net.isIPv4(ip)) return false
  const [a, b] = ip.split('.').map(Number)
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 100 && b >= 64 && b <= 127) return false // CGNAT 100.64.0.0/10
  if (a >= 224) return false // multicast & reserved
  return true
}

/** Address an echo service claims is our public exit address. */
function isGlobalAddress(ip: string, recordType: 'A' | 'AAAA'): boolean {
  return recordType === 'A' ? isGlobalIpv4(ip) : isUsablePublicIpv6(ip)
}

export interface IpEndpointResult {
  endpoint: string
  ip: string | null
}

export interface PublicIpProbe {
  ip: string | null
  results: IpEndpointResult[]
  /** echo services disagree => a proxy / tunnel / multi-line egress is in play */
  conflict: boolean
  conflictDetail: string | null
}

async function queryIpEndpoint(
  url: string,
  recordType: 'A' | 'AAAA',
  fetchImpl: FetchFn,
): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  timer.unref?.()
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'ddns-proxy-dashboard/1.0' },
    })
    if (!res.ok) return null
    const text = (await res.text()).trim().toLowerCase()
    // Private answers from an echo service are never publishable (NAT / broken proxy)
    return isGlobalAddress(text, recordType) ? text : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolve the host's public exit address.
 *
 * Every endpoint is queried in parallel instead of returning the first answer:
 * when a transparent proxy (e.g. on the router) or a multi-line egress is
 * involved, different echo services report *different* exit addresses, and
 * publishing whichever one answered first silently points DNS at a proxy node.
 * A strict majority wins; a split with no majority is reported as a conflict.
 */
export async function detectPublicIp(
  recordType: 'A' | 'AAAA',
  fetchImpl: FetchFn = globalThis.fetch,
  endpoints: string[] = recordType === 'A'
    ? getConfig().publicIpEndpointsV4
    : getConfig().publicIpEndpointsV6,
): Promise<PublicIpProbe> {
  const answers = await Promise.all(endpoints.map((url) => queryIpEndpoint(url, recordType, fetchImpl)))

  const results: IpEndpointResult[] = endpoints.map((endpoint, i) => ({ endpoint, ip: answers[i] }))
  const answered = answers.filter((ip): ip is string => Boolean(ip))
  const counts = new Map<string, number>()
  for (const ip of answered) counts.set(ip, (counts.get(ip) ?? 0) + 1)

  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const [topIp, topCount] = ranked[0] ?? [null, 0]
  const conflict = counts.size > 1

  return {
    ip: topCount >= 2 ? topIp : ranked.length === 1 ? topIp : null,
    results,
    conflict,
    conflictDetail: conflict
      ? results
          .map((r) => `${new URL(r.endpoint).hostname}=${r.ip ?? '失败'}`)
          .join(', ')
      : null,
  }
}

export interface PublicIpSnapshot {
  ipv4: string | null
  ipv6: string | null
  checkedAt: string | null
  /** an egress split was detected while probing either family */
  mismatch: boolean
  mismatchDetail: string | null
}

let cachedPublicIp: PublicIpSnapshot = {
  ipv4: null,
  ipv6: null,
  checkedAt: null,
  mismatch: false,
  mismatchDetail: null,
}

let lastRefreshMs = 0

export async function refreshPublicIpSnapshot(
  force = false,
  fetchImpl: FetchFn = globalThis.fetch,
): Promise<PublicIpSnapshot> {
  const now = Date.now()
  if (!force && lastRefreshMs > 0 && now - lastRefreshMs < 60_000) {
    return cachedPublicIp
  }

  const [v4, v6] = await Promise.all([
    detectPublicIp('A', fetchImpl),
    detectPublicIp('AAAA', fetchImpl),
  ])
  const details = [v4, v6]
    .filter((p) => p.conflict && p.conflictDetail)
    .map((p) => p.conflictDetail as string)

  lastRefreshMs = now
  cachedPublicIp = {
    ipv4: v4.ip,
    ipv6: v6.ip,
    checkedAt: new Date(now).toISOString(),
    mismatch: details.length > 0,
    mismatchDetail: details.join(' | ') || null,
  }
  return cachedPublicIp
}

export function getCachedPublicIp() {
  return cachedPublicIp
}
