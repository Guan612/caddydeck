import crypto from 'node:crypto'
import type { DnspodCredentials } from '@/lib/schemas'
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

const DNSPOD_HOST = 'dnspod.tencentcloudapi.com'
const DNSPOD_SERVICE = 'dnspod'
const DNSPOD_VERSION = '2021-03-23'
const CONTENT_TYPE = 'application/json; charset=utf-8'

function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex')
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest()
}

export function buildTc3Authorization(params: {
  secretId: string
  secretKey: string
  payload: string
  timestamp: number
  host?: string
  service?: string
}): string {
  const host = params.host ?? DNSPOD_HOST
  const service = params.service ?? DNSPOD_SERVICE
  const date = new Date(params.timestamp * 1000).toISOString().slice(0, 10)
  const canonicalHeaders = `content-type:${CONTENT_TYPE}\nhost:${host}\n`
  const signedHeaders = 'content-type;host'
  const hashedPayload = sha256Hex(params.payload)
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    hashedPayload,
  ].join('\n')

  const credentialScope = `${date}/${service}/tc3_request`
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(params.timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const secretDate = hmacSha256(`TC3${params.secretKey}`, date)
  const secretService = hmacSha256(secretDate, service)
  const secretSigning = hmacSha256(secretService, 'tc3_request')
  const signature = hmacSha256(secretSigning, stringToSign).toString('hex')

  return `TC3-HMAC-SHA256 Credential=${params.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
}

interface TcResponse<T> {
  Response: T & {
    Error?: {
      Code: string
      Message: string
    }
    RequestId?: string
  }
}

interface DnspodDomainItem {
  Name: string
}

interface DnspodRecordItem {
  RecordId: number
  Name: string
  Type: string
  Value: string
  Line: string
  TTL: number
}

export class DnspodDnsProvider implements DnsProviderAdapter {
  readonly type = 'dnspod' as const
  private readonly secretId: string
  private readonly secretKey: string
  private readonly fetchImpl: FetchFn

  constructor(credentials: DnspodCredentials, fetchImpl: FetchFn = globalThis.fetch) {
    this.secretId = credentials.secretId.trim()
    this.secretKey = credentials.secretKey.trim()
    this.fetchImpl = fetchImpl
  }

  private async request<T>(action: string, body: Record<string, unknown>): Promise<T> {
    const payload = JSON.stringify(body)
    const timestamp = Math.floor(Date.now() / 1000)
    const authorization = buildTc3Authorization({
      secretId: this.secretId,
      secretKey: this.secretKey,
      payload,
      timestamp,
    })

    const res = await this.fetchImpl(`https://${DNSPOD_HOST}/`, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': CONTENT_TYPE,
        Host: DNSPOD_HOST,
        'X-TC-Action': action,
        'X-TC-Version': DNSPOD_VERSION,
        'X-TC-Timestamp': String(timestamp),
      },
      body: payload,
    })

    const data = (await res.json().catch(() => null)) as TcResponse<T> | null
    if (!res.ok || !data?.Response) {
      throw new Error(`腾讯云 DNSPod API 错误: HTTP ${res.status} ${res.statusText}`)
    }
    if (data.Response.Error) {
      const err = new Error(
        `腾讯云 DNSPod API 错误: [${data.Response.Error.Code}] ${data.Response.Error.Message}`,
      ) as Error & { tcCode?: string }
      err.tcCode = data.Response.Error.Code
      throw err
    }
    return data.Response
  }

  private async resolveZoneDomain(fqdn: string): Promise<string> {
    const clean = fqdn.trim().toLowerCase().replace(/\.$/, '')
    const resp = await this.request<{ DomainList?: DnspodDomainItem[] }>('DescribeDomainList', {
      Limit: 100,
    })
    const domains = (resp.DomainList ?? []).map((d) => d.Name.toLowerCase())
    const matched = domains
      .filter((d) => clean === d || clean.endsWith(`.${d}`))
      .sort((a, b) => b.length - a.length)[0]

    if (!matched) {
      throw new Error(`在腾讯云 DNSPod 账号下未找到与 ${clean} 匹配的域名`)
    }
    return matched
  }

  async listDomains(): Promise<string[]> {
    const resp = await this.request<{ DomainList?: DnspodDomainItem[] }>('DescribeDomainList', {
      Limit: 100,
    })
    return Array.from(new Set((resp.DomainList ?? []).map((d) => d.Name.toLowerCase()))).sort()
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const resp = await this.request<{
        DomainCountInfo?: { AllTotal?: number }
        DomainList?: DnspodDomainItem[]
      }>('DescribeDomainList', { Limit: 5 })
      const count = resp.DomainCountInfo?.AllTotal ?? resp.DomainList?.length ?? 0
      return { ok: true, message: `腾讯云 DNSPod 连接成功，账号下共有 ${count} 个托管域名` }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  async upsertAddressRecord(params: UpsertAddressParams): Promise<UpsertAddressResult> {
    const domain = params.domain.trim().toLowerCase()
    const subdomain = params.subdomain.trim().toLowerCase() || '@'
    const effectiveTtl = Math.max(600, params.ttl)

    let records: DnspodRecordItem[] = []
    try {
      const resp = await this.request<{ RecordList?: DnspodRecordItem[] }>('DescribeRecordList', {
        Domain: domain,
        Subdomain: subdomain,
        RecordType: params.type,
        Limit: 100,
      })
      records = resp.RecordList ?? []
    } catch (err) {
      const tcCode = (err as Error & { tcCode?: string }).tcCode
      if (tcCode !== 'ResourceNotFound.NoDataOfRecord') {
        throw err
      }
    }

    const existing = records.find(
      (r) => r.Name.toLowerCase() === subdomain && r.Type === params.type,
    )

    if (existing) {
      if (existing.Value === params.ip && Number(existing.TTL) === effectiveTtl) {
        return { recordId: String(existing.RecordId), changed: false }
      }
      const updated = await this.request<{ RecordId: number }>('ModifyRecord', {
        Domain: domain,
        RecordId: existing.RecordId,
        SubDomain: subdomain,
        RecordType: params.type,
        RecordLine: existing.Line || '默认',
        Value: params.ip,
        TTL: effectiveTtl,
      })
      return { recordId: String(updated.RecordId || existing.RecordId), changed: true }
    }

    const created = await this.request<{ RecordId: number }>('CreateRecord', {
      Domain: domain,
      SubDomain: subdomain,
      RecordType: params.type,
      RecordLine: '默认',
      Value: params.ip,
      TTL: effectiveTtl,
    })
    return { recordId: String(created.RecordId), changed: true }
  }

  async deleteAddressRecord(params: DeleteAddressParams): Promise<DeleteAddressResult> {
    const domain = params.domain.trim().toLowerCase()
    const subdomain = params.subdomain.trim().toLowerCase() || '@'

    let records: DnspodRecordItem[] = []
    try {
      const resp = await this.request<{ RecordList?: DnspodRecordItem[] }>('DescribeRecordList', {
        Domain: domain,
        Subdomain: subdomain,
        RecordType: params.type,
        Limit: 100,
      })
      records = resp.RecordList ?? []
    } catch (err) {
      const tcCode = (err as Error & { tcCode?: string }).tcCode
      if (tcCode !== 'ResourceNotFound.NoDataOfRecord') {
        throw err
      }
    }

    const matched = records.filter(
      (r) => r.Name.toLowerCase() === subdomain && r.Type === params.type,
    )

    for (const rec of matched) {
      await this.request('DeleteRecord', {
        Domain: domain,
        RecordId: rec.RecordId,
      })
    }

    return { deletedCount: matched.length }
  }

  async createTxtRecord(params: CreateTxtParams): Promise<CreateTxtResult> {
    const zoneDomain = await this.resolveZoneDomain(params.hintDomain || params.fqdn)
    const { rr } = splitFqdnByZone(params.fqdn, zoneDomain)
    const created = await this.request<{ RecordId: number }>('CreateRecord', {
      Domain: zoneDomain,
      SubDomain: rr,
      RecordType: 'TXT',
      RecordLine: '默认',
      Value: params.value,
      TTL: Math.max(600, params.ttl ?? 600),
    })
    return { recordId: String(created.RecordId), zoneDomain }
  }

  async deleteTxtRecord(params: DeleteTxtParams): Promise<void> {
    const zoneDomain = params.zoneDomain || (await this.resolveZoneDomain(params.fqdn))
    await this.request('DeleteRecord', {
      Domain: zoneDomain,
      RecordId: Number(params.recordId),
    })
  }
}
