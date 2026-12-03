import { formatFqdn } from '@/lib/format'
import type { CloudflareCredentials } from '@/lib/schemas'
import {
  candidateZonesForFqdn,
  type CreateTxtParams,
  type CreateTxtResult,
  type DeleteAddressParams,
  type DeleteAddressResult,
  type DeleteTxtParams,
  type DnsProviderAdapter,
  type FetchFn,
  type UpsertAddressParams,
  type UpsertAddressResult,
} from './types'

const CF_API_BASE = 'https://api.cloudflare.com/client/v4'

interface CfResponse<T> {
  success: boolean
  errors?: Array<{ code: number; message: string }>
  result: T
}

interface CfZone {
  id: string
  name: string
  status?: string
}

interface CfRecord {
  id: string
  type: string
  name: string
  content: string
  ttl: number
  proxied?: boolean
}

export class CloudflareDnsProvider implements DnsProviderAdapter {
  readonly type = 'cloudflare' as const
  private readonly apiToken: string
  private readonly configuredZoneId?: string
  private readonly fetchImpl: FetchFn
  private readonly zoneCache = new Map<string, { id: string; name: string }>()

  constructor(credentials: CloudflareCredentials, fetchImpl: FetchFn = globalThis.fetch) {
    this.apiToken = credentials.apiToken.trim()
    this.configuredZoneId = credentials.zoneId?.trim() || undefined
    this.fetchImpl = fetchImpl
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(`${CF_API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })

    const data = (await res.json().catch(() => null)) as CfResponse<T> | null
    if (!res.ok || !data || !data.success) {
      const errMsg =
        data?.errors?.map((e) => `[${e.code}] ${e.message}`).join('; ') ||
        `HTTP ${res.status} ${res.statusText}`
      throw new Error(`Cloudflare API 错误: ${errMsg}`)
    }
    return data.result
  }

  private async resolveZone(fqdn: string): Promise<{ id: string; name: string }> {
    const clean = fqdn.trim().toLowerCase().replace(/\.$/, '')
    if (this.configuredZoneId) {
      return { id: this.configuredZoneId, name: clean }
    }

    const candidates = candidateZonesForFqdn(clean)
    for (const candidate of candidates) {
      const cached = this.zoneCache.get(candidate)
      if (cached) return cached
    }

    for (const candidate of candidates) {
      const zones = await this.request<CfZone[]>(
        `/zones?name=${encodeURIComponent(candidate)}&status=active`,
      )
      if (zones.length > 0) {
        const hit = { id: zones[0].id, name: zones[0].name }
        this.zoneCache.set(candidate, hit)
        this.zoneCache.set(hit.name.toLowerCase(), hit)
        return hit
      }
    }

    throw new Error(`在 Cloudflare 账号下未找到与 ${clean} 匹配的活跃 Zone`)
  }

  async listDomains(): Promise<string[]> {
    if (this.configuredZoneId) {
      const zone = await this.request<CfZone>(`/zones/${this.configuredZoneId}`)
      return zone?.name ? [zone.name.toLowerCase()] : []
    }
    const zones = await this.request<CfZone[]>('/zones?status=active&per_page=50')
    return Array.from(new Set(zones.map((z) => z.name.toLowerCase()))).sort()
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      try {
        const verify = await this.request<{ status: string }>('/user/tokens/verify')
        if (verify?.status === 'active') {
          return { ok: true, message: 'Cloudflare API Token 校验通过 (active)' }
        }
      } catch {
        // Account-scoped API tokens may not support /user/tokens/verify; fall back to listing 1 zone
      }

      if (this.configuredZoneId) {
        const zone = await this.request<CfZone>(`/zones/${this.configuredZoneId}`)
        return { ok: true, message: `连接成功，Zone: ${zone.name}` }
      }

      const zones = await this.request<CfZone[]>('/zones?per_page=1')
      return {
        ok: true,
        message:
          zones.length > 0
            ? `连接成功，检测到托管域名 ${zones[0].name}`
            : 'API Token 有效，但账号下暂无活跃 Zone',
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async upsertAddressRecord(params: UpsertAddressParams): Promise<UpsertAddressResult> {
    const fqdn = formatFqdn(params.domain, params.subdomain)
    const zone = await this.resolveZone(params.domain)
    const proxied = Boolean(params.proxied)
    const effectiveTtl = proxied ? 1 : Math.max(60, params.ttl)

    const existing = await this.request<CfRecord[]>(
      `/zones/${zone.id}/dns_records?type=${params.type}&name=${encodeURIComponent(fqdn)}`,
    )

    if (existing.length > 0) {
      const rec = existing[0]
      if (
        rec.content === params.ip &&
        Boolean(rec.proxied) === proxied &&
        (proxied || rec.ttl === effectiveTtl)
      ) {
        return { recordId: rec.id, changed: false }
      }

      const updated = await this.request<CfRecord>(
        `/zones/${zone.id}/dns_records/${rec.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            type: params.type,
            name: fqdn,
            content: params.ip,
            ttl: effectiveTtl,
            proxied,
          }),
        },
      )
      return { recordId: updated.id, changed: true }
    }

    const created = await this.request<CfRecord>(`/zones/${zone.id}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({
        type: params.type,
        name: fqdn,
        content: params.ip,
        ttl: effectiveTtl,
        proxied,
      }),
    })
    return { recordId: created.id, changed: true }
  }

  async deleteAddressRecord(params: DeleteAddressParams): Promise<DeleteAddressResult> {
    const fqdn = formatFqdn(params.domain, params.subdomain)
    const zone = await this.resolveZone(params.domain)

    const existing = await this.request<CfRecord[]>(
      `/zones/${zone.id}/dns_records?type=${params.type}&name=${encodeURIComponent(fqdn)}`,
    )
    const matched = existing.filter(
      (r) => r.name.toLowerCase() === fqdn && r.type === params.type,
    )

    for (const rec of matched) {
      await this.request<{ id: string }>(`/zones/${zone.id}/dns_records/${rec.id}`, {
        method: 'DELETE',
      })
    }

    return { deletedCount: matched.length }
  }

  async createTxtRecord(params: CreateTxtParams): Promise<CreateTxtResult> {
    const zone = await this.resolveZone(params.hintDomain || params.fqdn)
    const cleanFqdn = params.fqdn.trim().toLowerCase().replace(/\.$/, '')
    const created = await this.request<CfRecord>(`/zones/${zone.id}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'TXT',
        name: cleanFqdn,
        content: params.value,
        ttl: Math.max(60, params.ttl ?? 120),
      }),
    })
    return { recordId: created.id, zoneDomain: zone.name }
  }

  async deleteTxtRecord(params: DeleteTxtParams): Promise<void> {
    const zoneHint = params.zoneDomain || params.fqdn
    // Fast path: reuse a zone cached during createTxtRecord to avoid an extra lookup
    let zone: { id: string; name: string } | undefined
    for (const candidate of candidateZonesForFqdn(zoneHint.trim().toLowerCase().replace(/\.$/, ''))) {
      const cached = this.zoneCache.get(candidate)
      if (cached) {
        zone = cached
        break
      }
    }
    if (!zone) {
      zone = await this.resolveZone(zoneHint)
    }
    await this.request<{ id: string }>(
      `/zones/${zone.id}/dns_records/${params.recordId}`,
      { method: 'DELETE' },
    )
  }
}
