import { eq } from 'drizzle-orm'
import { maskSecret } from '@/lib/format'
import type {
  AliyunCredentials,
  CloudflareCredentials,
  DnsProviderCredentials,
  DnsProviderType,
  DnspodCredentials,
} from '@/lib/schemas'
import { decryptJson } from '@/server/db/crypto'
import { dnsProviders, getDb, type DnsProviderRecord } from '@/server/db'
import { AliyunDnsProvider } from './aliyun'
import { CloudflareDnsProvider } from './cloudflare'
import { DnspodDnsProvider } from './dnspod'
import type { DnsProviderAdapter, FetchFn } from './types'

export function createDnsProviderAdapter(
  type: DnsProviderType,
  credentials: DnsProviderCredentials,
  fetchImpl?: FetchFn,
): DnsProviderAdapter {
  switch (type) {
    case 'cloudflare':
      return new CloudflareDnsProvider(credentials as CloudflareCredentials, fetchImpl)
    case 'aliyun':
      return new AliyunDnsProvider(credentials as AliyunCredentials, fetchImpl)
    case 'dnspod':
      return new DnspodDnsProvider(credentials as DnspodCredentials, fetchImpl)
  }
}

export async function getDnsProviderAdapterById(
  providerId: string,
  fetchImpl?: FetchFn,
): Promise<{ row: DnsProviderRecord; adapter: DnsProviderAdapter }> {
  const db = getDb()
  const rows = await db
    .select()
    .from(dnsProviders)
    .where(eq(dnsProviders.id, providerId))
    .limit(1)
  if (rows.length === 0) {
    throw new Error(`未找到指定的 DNS 服务商凭据 (${providerId})`)
  }
  const row = rows[0]
  const credentials = decryptJson<DnsProviderCredentials>(row.credentialsEncrypted)
  const adapter = createDnsProviderAdapter(row.type, credentials, fetchImpl)
  return { row, adapter }
}

export function maskProviderCredentials(
  type: DnsProviderType,
  credentials: Record<string, string | undefined>,
): Record<string, string> {
  if (type === 'cloudflare') {
    const out: Record<string, string> = {
      apiToken: maskSecret(credentials.apiToken ?? ''),
    }
    if (credentials.zoneId) out.zoneId = credentials.zoneId
    return out
  }
  if (type === 'aliyun') {
    return {
      accessKeyId: maskSecret(credentials.accessKeyId ?? ''),
      accessKeySecret: maskSecret(credentials.accessKeySecret ?? ''),
    }
  }
  return {
    secretId: maskSecret(credentials.secretId ?? ''),
    secretKey: maskSecret(credentials.secretKey ?? ''),
  }
}

export * from './types'
export { CloudflareDnsProvider, AliyunDnsProvider, DnspodDnsProvider }
