import { describe, expect, it, vi } from 'vitest'
import { AliyunDnsProvider, signAliyunRpcParams } from '@/server/providers/dns/aliyun'
import { CloudflareDnsProvider } from '@/server/providers/dns/cloudflare'
import { DnspodDnsProvider, buildTc3Authorization } from '@/server/providers/dns/dnspod'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

// ===== Cloudflare =====
describe('Cloudflare DNS provider', () => {
  it('lists records and PUTs only when content actually differs', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      calls.push({ url: s, init })
      if (s.includes('/zones?name=')) {
        return jsonResponse({ success: true, result: [{ id: 'zone-1', name: 'example.com' }] })
      }
      if (s.includes('/dns_records?')) {
        return jsonResponse({
          success: true,
          result: [
            {
              id: 'rec-old',
              type: 'A',
              name: 'home.example.com',
              content: '1.2.3.4',
              ttl: 300,
              proxied: false,
            },
          ],
        })
      }
      return jsonResponse({ success: true, result: { id: 'rec-old' } })
    })

    const provider = new CloudflareDnsProvider(
      { apiToken: 'cf-token-123' },
      fetchMock as unknown as typeof globalThis.fetch,
    )
    const res = await provider.upsertAddressRecord({
      domain: 'example.com',
      subdomain: 'home',
      type: 'A',
      ip: '5.6.7.8',
      ttl: 300,
      proxied: false,
    })

    expect(res.recordId).toBe('rec-old')
    expect(res.changed).toBe(true)
    const put = calls.find((c) => c.init?.method === 'PUT')
    expect(put).toBeDefined()
    const body = JSON.parse(String(put!.init!.body))
    expect(body.content).toBe('5.6.7.8')
    expect(body.name).toBe('home.example.com')
    const headers = put!.init!.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer cf-token-123')
  })

  it('skips API update when record already matches desired IP/ttl', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        success: true,
        result: [
          {
            id: 'rec-same',
            type: 'A',
            name: 'home.example.com',
            content: '1.2.3.4',
            ttl: 300,
            proxied: false,
          },
        ],
      }),
    )
    const provider = new CloudflareDnsProvider(
      { apiToken: 'cf-token-123', zoneId: 'zone-1' },
      fetchMock,
    )
    const res = await provider.upsertAddressRecord({
      domain: 'example.com',
      subdomain: 'home',
      type: 'A',
      ip: '1.2.3.4',
      ttl: 300,
    })
    expect(res.changed).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('creates TXT record for DNS-01 and deletes it afterwards', async () => {
    const calls: string[] = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      calls.push(`${init?.method ?? 'GET'} ${s}`)
      if (s.includes('/zones?name=example.com')) {
        return jsonResponse({ success: true, result: [{ id: 'zone-1', name: 'example.com' }] })
      }
      if (init?.method === 'POST') {
        return jsonResponse({ success: true, result: { id: 'txt-new' } })
      }
      if (init?.method === 'DELETE') {
        return jsonResponse({ success: true, result: { id: 'txt-new' } })
      }
      return jsonResponse({ success: true, result: [] })
    })
    const provider = new CloudflareDnsProvider(
      { apiToken: 'cf-t' },
      fetchMock as unknown as typeof globalThis.fetch,
    )

    const created = await provider.createTxtRecord({
      fqdn: '_acme-challenge.example.com',
      value: 'txt-value-xyz',
    })
    expect(created.recordId).toBe('txt-new')
    expect(created.zoneDomain).toBe('example.com')

    await provider.deleteTxtRecord({
      fqdn: '_acme-challenge.example.com',
      recordId: 'txt-new',
      zoneDomain: 'example.com',
    })
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(true)
  })

  it('throws descriptive error when API returns failure', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { success: false, errors: [{ code: 9109, message: 'Invalid access token' }] },
        403,
      ),
    )
    const provider = new CloudflareDnsProvider({ apiToken: 'bad' }, fetchMock)
    const res = await provider.testConnection()
    expect(res.ok).toBe(false)
    expect(res.message).toContain('9109')
  })

  it('lists active hosted zones via listDomains()', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        success: true,
        result: [
          { id: 'z2', name: 'beta.org' },
          { id: 'z1', name: 'alpha.com' },
        ],
      }),
    )
    const provider = new CloudflareDnsProvider(
      { apiToken: 'cf-t' },
      fetchMock as unknown as typeof globalThis.fetch,
    )
    expect(await provider.listDomains()).toEqual(['alpha.com', 'beta.org'])
  })
})

// ===== Aliyun =====
describe('Aliyun DNS provider', () => {
  it('signs RPC params with HMAC-SHA1 per RFC3986 rules', () => {
    const params = {
      Format: 'JSON',
      Action: 'DescribeDomains',
      AccessKeyId: 'testkey',
      Timestamp: '2026-01-01T00:00:00Z',
      SignatureMethod: 'HMAC-SHA1',
      SignatureVersion: '1.0',
      SignatureNonce: 'abc123',
      Version: '2015-01-09',
    }
    const { signature, queryString } = signAliyunRpcParams(params, 'secret&')
    expect(Buffer.from(signature, 'base64').length).toBe(20)
    expect(queryString).not.toContain('*')
    const again = signAliyunRpcParams(params, 'secret&')
    expect(again.signature).toBe(signature)
  })

  it('upserts A record via UpdateDomainRecord when value differs', async () => {
    const actions: string[] = []
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = new URL(String(url))
      const action = u.searchParams.get('Action') ?? ''
      actions.push(action)
      if (action === 'DescribeDomainRecords') {
        return jsonResponse({
          DomainRecords: {
            Record: [{ RecordId: '111', RR: 'home', Type: 'A', Value: '9.9.9.9', TTL: 600 }],
          },
        })
      }
      return jsonResponse({ RecordId: '111' })
    })

    const provider = new AliyunDnsProvider(
      { accessKeyId: 'k', accessKeySecret: 's' },
      fetchMock as unknown as typeof globalThis.fetch,
    )
    const res = await provider.upsertAddressRecord({
      domain: 'example.com',
      subdomain: 'home',
      type: 'A',
      ip: '8.8.8.8',
      ttl: 600,
    })
    expect(res.changed).toBe(true)
    expect(actions).toContain('UpdateDomainRecord')
  })

  it('resolves longest matching zone domain for TXT records', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const action = new URL(String(url)).searchParams.get('Action')
      if (action === 'DescribeDomains') {
        return jsonResponse({
          Domains: { Domain: [{ DomainName: 'example.com' }, { DomainName: 'other.org' }] },
        })
      }
      return jsonResponse({ RecordId: '222' })
    })
    const provider = new AliyunDnsProvider(
      { accessKeyId: 'k', accessKeySecret: 's' },
      fetchMock as unknown as typeof globalThis.fetch,
    )
    const created = await provider.createTxtRecord({
      fqdn: '_acme-challenge.sub.example.com',
      value: 'v',
    })
    expect(created.zoneDomain).toBe('example.com')
    const addedCall = fetchMock.mock.calls.find(([url]) => {
      const u = new URL(String(url))
      return u.searchParams.get('Action') === 'AddDomainRecord'
    })
    expect(addedCall).toBeDefined()
    const rr = new URL(String(addedCall![0])).searchParams.get('RR')
    expect(rr).toBe('_acme-challenge.sub')
  })
})

// ===== DNSPod =====
describe('Tencent DNSPod provider', () => {
  it('builds TC3-HMAC-SHA256 authorization with correct structure', () => {
    const auth = buildTc3Authorization({
      secretId: 'AKIDtest',
      secretKey: 'secret',
      payload: '{}',
      timestamp: 1767225600,
    })
    expect(auth).toMatch(
      /^TC3-HMAC-SHA256 Credential=AKIDtest\/\d{4}-\d{2}-\d{2}\/dnspod\/tc3_request, SignedHeaders=content-type;host, Signature=[0-9a-f]{64}$/,
    )
  })

  it('creates A record via CreateRecord with default line', async () => {
    const calls: Array<{ action: string; body: Record<string, unknown>; headers: Record<string, string> }> = []
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      const action = headers['X-TC-Action'] ?? ''
      const body = JSON.parse(String(init?.body ?? '{}'))
      calls.push({ action, body, headers })
      if (action === 'DescribeRecordList') {
        return jsonResponse({
          Response: {
            Error: { Code: 'ResourceNotFound.NoDataOfRecord', Message: '记录列表为空' },
          },
        })
      }
      return jsonResponse({ Response: { RecordId: 42 } })
    })

    const provider = new DnspodDnsProvider(
      { secretId: 'id', secretKey: 'key' },
      fetchMock as unknown as typeof globalThis.fetch,
    )

    const res = await provider.upsertAddressRecord({
      domain: 'example.com',
      subdomain: 'home',
      type: 'A',
      ip: '3.3.3.3',
      ttl: 600,
    })
    expect(res.recordId).toBe('42')
    expect(res.changed).toBe(true)

    const createCall = calls.find((c) => c.action === 'CreateRecord')
    expect(createCall).toBeDefined()
    expect(createCall!.body.Domain).toBe('example.com')
    expect(createCall!.body.SubDomain).toBe('home')
    expect(createCall!.body.RecordLine).toBe('默认')
    expect(createCall!.body.Value).toBe('3.3.3.3')
    expect(createCall!.headers.Authorization).toMatch(/^TC3-HMAC-SHA256 /)
  })

  it('surfaces TC3 API errors with code and message', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ Response: { Error: { Code: 'InvalidCredential', Message: '密钥错误' } } }),
    )
    const provider = new DnspodDnsProvider(
      { secretId: 'id', secretKey: 'key' },
      fetchMock as unknown as typeof globalThis.fetch,
    )
    const res = await provider.testConnection()
    expect(res.ok).toBe(false)
    expect(res.message).toContain('InvalidCredential')
  })

  it('deletes matching A/AAAA records across Cloudflare, Aliyun, and DNSPod', async () => {
    // 1. Cloudflare
    const cfCalls: Array<{ method: string; url: string }> = []
    const cfFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      cfCalls.push({ method: init?.method ?? 'GET', url: s })
      if (s.includes('/dns_records?')) {
        return jsonResponse({
          success: true,
          result: [{ id: 'cf-rec-1', type: 'A', name: 'sub.example.com', content: '1.1.1.1', ttl: 300 }],
        })
      }
      return jsonResponse({ success: true, result: { id: 'cf-rec-1' } })
    })
    const cf = new CloudflareDnsProvider(
      { apiToken: 'cf-token-123', zoneId: 'zone-1' },
      cfFetch as unknown as typeof globalThis.fetch,
    )
    const cfDel = await cf.deleteAddressRecord({ domain: 'example.com', subdomain: 'sub', type: 'A' })
    expect(cfDel.deletedCount).toBe(1)
    expect(cfCalls.some((c) => c.method === 'DELETE' && c.url.endsWith('/dns_records/cf-rec-1'))).toBe(true)

    // 2. Aliyun
    const aliActions: string[] = []
    const aliFetch = vi.fn(async (url: string | URL) => {
      const u = new URL(String(url))
      const action = u.searchParams.get('Action') ?? ''
      aliActions.push(action)
      if (action === 'DescribeDomainRecords') {
        return jsonResponse({
          DomainRecords: {
            Record: [
              { RecordId: 'ali-1', RR: 'sub', Type: 'A', Value: '1.1.1.1', TTL: 600 },
              { RecordId: 'ali-2', RR: 'sub2', Type: 'A', Value: '1.1.1.1', TTL: 600 },
            ],
          },
        })
      }
      return jsonResponse({ RecordId: 'ali-1' })
    })
    const ali = new AliyunDnsProvider(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      aliFetch as unknown as typeof globalThis.fetch,
    )
    const aliDel = await ali.deleteAddressRecord({ domain: 'example.com', subdomain: 'sub', type: 'A' })
    expect(aliDel.deletedCount).toBe(1)
    expect(aliActions).toContain('DeleteDomainRecord')

    // 3. DNSPod
    const dpActions: Array<{ action: string; body: Record<string, unknown> }> = []
    const dpFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      const action = headers['X-TC-Action'] ?? ''
      const body = JSON.parse(String(init?.body ?? '{}'))
      dpActions.push({ action, body })
      if (action === 'DescribeRecordList') {
        return jsonResponse({
          Response: {
            RecordList: [{ RecordId: 99, Name: 'sub', Type: 'AAAA', Value: '2001:db8::1', Line: '默认', TTL: 600 }],
          },
        })
      }
      return jsonResponse({ Response: {} })
    })
    const dp = new DnspodDnsProvider(
      { secretId: 'id', secretKey: 'key' },
      dpFetch as unknown as typeof globalThis.fetch,
    )
    const dpDel = await dp.deleteAddressRecord({ domain: 'example.com', subdomain: 'sub', type: 'AAAA' })
    expect(dpDel.deletedCount).toBe(1)
    const dpDelCall = dpActions.find((c) => c.action === 'DeleteRecord')
    expect(dpDelCall).toBeDefined()
    expect(dpDelCall!.body.RecordId).toBe(99)
  })
})
