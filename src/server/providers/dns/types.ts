import type { DnsProviderType } from '@/lib/schemas'

export interface UpsertAddressParams {
  domain: string
  subdomain: string // '@', 'www', 'sub.a', '*'
  type: 'A' | 'AAAA'
  ip: string
  ttl: number
  proxied?: boolean
}

export interface UpsertAddressResult {
  recordId: string
  changed: boolean
}

export interface DeleteAddressParams {
  domain: string
  subdomain: string // '@', 'www', 'sub.a', '*'
  type: 'A' | 'AAAA'
}

export interface DeleteAddressResult {
  deletedCount: number
}

export interface CreateTxtParams {
  fqdn: string // e.g. _acme-challenge.example.com
  value: string
  ttl?: number
  hintDomain?: string
}

export interface CreateTxtResult {
  recordId: string
  zoneDomain: string
}

export interface DeleteTxtParams {
  fqdn: string
  recordId: string
  zoneDomain?: string
}

export interface DnsProviderAdapter {
  readonly type: DnsProviderType
  testConnection(): Promise<{ ok: boolean; message: string }>
  listDomains(): Promise<string[]>
  upsertAddressRecord(params: UpsertAddressParams): Promise<UpsertAddressResult>
  deleteAddressRecord(params: DeleteAddressParams): Promise<DeleteAddressResult>
  createTxtRecord(params: CreateTxtParams): Promise<CreateTxtResult>
  deleteTxtRecord(params: DeleteTxtParams): Promise<void>
}

export type FetchFn = typeof globalThis.fetch

export function splitFqdnByZone(fqdn: string, zoneDomain: string): {
  zoneDomain: string
  rr: string
} {
  const cleanFqdn = fqdn.trim().toLowerCase().replace(/\.$/, '')
  const cleanZone = zoneDomain.trim().toLowerCase().replace(/\.$/, '')
  if (cleanFqdn === cleanZone) {
    return { zoneDomain: cleanZone, rr: '@' }
  }
  if (cleanFqdn.endsWith(`.${cleanZone}`)) {
    return {
      zoneDomain: cleanZone,
      rr: cleanFqdn.slice(0, -(cleanZone.length + 1)),
    }
  }
  throw new Error(`域名 ${cleanFqdn} 不属于托管区域 ${cleanZone}`)
}

export function candidateZonesForFqdn(fqdn: string): string[] {
  const labels = fqdn.trim().toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  const candidates: string[] = []
  for (let i = 0; i <= labels.length - 2; i += 1) {
    candidates.push(labels.slice(i).join('.'))
  }
  return candidates
}
