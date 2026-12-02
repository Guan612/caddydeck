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

export function detectIpFromInterface(
  interfaceName: string,
  recordType: 'A' | 'AAAA',
): string | null {
  const interfaces = listNetworkInterfaces()
  const found = interfaces.find((i) => i.name === interfaceName)
  if (!found) return null
  if (recordType === 'A') return found.ipv4[0] ?? null
  return found.ipv6[0] ?? null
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
