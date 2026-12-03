import crypto from 'node:crypto'
import type { AliyunCredentials } from '@/lib/schemas'
import {
  splitFqdnByZone,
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

const ALIYUN_DNS_ENDPOINT = 'https://alidns.aliyuncs.com/'

function aliyunPercentEncode(input: string): string {
  return encodeURIComponent(input)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~')
}

export function signAliyunRpcParams(
  params: Record<string, string>,
  accessKeySecret: string,
  method: 'GET' | 'POST' = 'GET',
): { queryString: string; signature: string } {
  const sortedKeys = Object.keys(params).sort()
  const canonical = sortedKeys
    .map((k) => `${aliyunPercentEncode(k)}=${aliyunPercentEncode(params[k])}`)
    .join('&')
  const stringToSign = `${method}&${aliyunPercentEncode('/')}&${aliyunPercentEncode(canonical)}`
  const signature = crypto
    .createHmac('sha1', `${accessKeySecret}&`)
    .update(stringToSign)
    .digest('base64')
  return {
    signature,
    queryString: `${canonical}&Signature=${aliyunPercentEncode(signature)}`,
  }
}

interface AliyunDomainItem {
  DomainName: string
}

interface AliyunRecordItem {
  RecordId: string
  RR: string
  Type: string
  Value: string
  TTL: number
  Status?: string
}

export class AliyunDnsProvider implements DnsProviderAdapter {
  readonly type = 'aliyun' as const
  private readonly accessKeyId: string
  private readonly accessKeySecret: string
  private readonly fetchImpl: FetchFn

  constructor(credentials: AliyunCredentials, fetchImpl: FetchFn = globalThis.fetch) {
    this.accessKeyId = credentials.accessKeyId.trim()
    this.accessKeySecret = credentials.accessKeySecret.trim()
    this.fetchImpl = fetchImpl
  }

  private async rpc<T>(action: string, extraParams: Record<string, string | number> = {}): Promise<T> {
    const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
    const baseParams: Record<string, string> = {
      Format: 'JSON',
      Version: '2015-01-09',
      AccessKeyId: this.accessKeyId,
      SignatureMethod: 'HMAC-SHA1',
      Timestamp: timestamp,
      SignatureVersion: '1.0',
      SignatureNonce: crypto.randomBytes(16).toString('hex'),
      Action: action,
    }

    for (const [k, v] of Object.entries(extraParams)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        baseParams[k] = String(v)
      }
    }

    const { queryString } = signAliyunRpcParams(baseParams, this.accessKeySecret, 'GET')
    const res = await this.fetchImpl(`${ALIYUN_DNS_ENDPOINT}?${queryString}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })

    const data = (await res.json().catch(() => null)) as
      | (T & { Code?: string; Message?: string })
      | null

    if (!res.ok || !data || data.Code) {
      const msg = data?.Code
        ? `[${data.Code}] ${data.Message || ''}`
        : `HTTP ${res.status} ${res.statusText}`
      throw new Error(`阿里云 DNS API 错误: ${msg}`)
    }
    return data
  }

  private async resolveZoneDomain(fqdn: string): Promise<string> {
    const clean = fqdn.trim().toLowerCase().replace(/\.$/, '')
    const resp = await this.rpc<{ Domains?: { Domain?: AliyunDomainItem[] } }>('DescribeDomains', {
      PageNumber: 1,
      PageSize: 100,
    })
    const domains = (resp.Domains?.Domain ?? []).map((d) => d.DomainName.toLowerCase())
    const matched = domains
      .filter((d) => clean === d || clean.endsWith(`.${d}`))
      .sort((a, b) => b.length - a.length)[0]

    if (!matched) {
      throw new Error(`在阿里云账号下未找到与 ${clean} 匹配的域名`)
    }
    return matched
  }

  async listDomains(): Promise<string[]> {
    const resp = await this.rpc<{ Domains?: { Domain?: AliyunDomainItem[] } }>('DescribeDomains', {
      PageNumber: 1,
      PageSize: 100,
    })
    return Array.from(
      new Set((resp.Domains?.Domain ?? []).map((d) => d.DomainName.toLowerCase())),
    ).sort()
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const resp = await this.rpc<{
        TotalCount?: number
        Domains?: { Domain?: AliyunDomainItem[] }
      }>('DescribeDomains', { PageNumber: 1, PageSize: 5 })
      const count = resp.TotalCount ?? resp.Domains?.Domain?.length ?? 0
      return { ok: true, message: `阿里云 DNS 连接成功，账号下共有 ${count} 个托管域名` }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  async upsertAddressRecord(params: UpsertAddressParams): Promise<UpsertAddressResult> {
    const rr = params.subdomain.trim().toLowerCase() || '@'
    const domain = params.domain.trim().toLowerCase()
    const effectiveTtl = Math.max(600, params.ttl)

    const listResp = await this.rpc<{
      DomainRecords?: { Record?: AliyunRecordItem[] }
    }>('DescribeDomainRecords', {
      DomainName: domain,
      RRKeyWord: rr,
      Type: params.type,
      PageSize: 100,
    })

    const existing = (listResp.DomainRecords?.Record ?? []).find(
      (r) => r.RR.toLowerCase() === rr && r.Type === params.type,
    )

    if (existing) {
      if (existing.Value === params.ip && Number(existing.TTL) === effectiveTtl) {
        return { recordId: existing.RecordId, changed: false }
      }
      const updated = await this.rpc<{ RecordId: string }>('UpdateDomainRecord', {
        RecordId: existing.RecordId,
        RR: rr,
        Type: params.type,
        Value: params.ip,
        TTL: effectiveTtl,
      })
      return { recordId: updated.RecordId || existing.RecordId, changed: true }
    }

    const created = await this.rpc<{ RecordId: string }>('AddDomainRecord', {
      DomainName: domain,
      RR: rr,
      Type: params.type,
      Value: params.ip,
      TTL: effectiveTtl,
    })
    return { recordId: created.RecordId, changed: true }
  }

  async deleteAddressRecord(params: DeleteAddressParams): Promise<DeleteAddressResult> {
    const rr = params.subdomain.trim().toLowerCase() || '@'
    const domain = params.domain.trim().toLowerCase()

    const listResp = await this.rpc<{
      DomainRecords?: { Record?: AliyunRecordItem[] }
    }>('DescribeDomainRecords', {
      DomainName: domain,
      RRKeyWord: rr,
      Type: params.type,
      PageSize: 100,
    })

    const matched = (listResp.DomainRecords?.Record ?? []).filter(
      (r) => r.RR.toLowerCase() === rr && r.Type === params.type,
    )

    for (const rec of matched) {
      await this.rpc('DeleteDomainRecord', {
        RecordId: rec.RecordId,
      })
    }

    return { deletedCount: matched.length }
  }

  async createTxtRecord(params: CreateTxtParams): Promise<CreateTxtResult> {
    const zoneDomain = await this.resolveZoneDomain(params.hintDomain || params.fqdn)
    const { rr } = splitFqdnByZone(params.fqdn, zoneDomain)
    const created = await this.rpc<{ RecordId: string }>('AddDomainRecord', {
      DomainName: zoneDomain,
      RR: rr,
      Type: 'TXT',
      Value: params.value,
      TTL: Math.max(600, params.ttl ?? 600),
    })
    return { recordId: created.RecordId, zoneDomain }
  }

  async deleteTxtRecord(params: DeleteTxtParams): Promise<void> {
    await this.rpc('DeleteDomainRecord', {
      RecordId: params.recordId,
    })
  }
}
