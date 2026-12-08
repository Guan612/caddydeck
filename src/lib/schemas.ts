import { z } from 'zod'

// ===== DNS Providers =====
export const DnsProviderTypeSchema = z.enum(['cloudflare', 'aliyun', 'dnspod'])
export type DnsProviderType = z.infer<typeof DnsProviderTypeSchema>

export const CloudflareCredentialsSchema = z.object({
  apiToken: z.string().min(10, 'Cloudflare API Token 长度过短'),
  zoneId: z.string().trim().optional(),
})

export const AliyunCredentialsSchema = z.object({
  accessKeyId: z.string().min(4, '请填写阿里云 AccessKey ID'),
  accessKeySecret: z.string().min(4, '请填写阿里云 AccessKey Secret'),
})

export const DnspodCredentialsSchema = z.object({
  secretId: z.string().min(4, '请填写腾讯云 SecretId'),
  secretKey: z.string().min(4, '请填写腾讯云 SecretKey'),
})

export type CloudflareCredentials = z.infer<typeof CloudflareCredentialsSchema>
export type AliyunCredentials = z.infer<typeof AliyunCredentialsSchema>
export type DnspodCredentials = z.infer<typeof DnspodCredentialsSchema>
export type DnsProviderCredentials =
  | CloudflareCredentials
  | AliyunCredentials
  | DnspodCredentials

export const CreateDnsProviderSchema = z.discriminatedUnion('type', [
  z.object({
    name: z.string().trim().min(1, '请输入名称').max(80),
    type: z.literal('cloudflare'),
    credentials: CloudflareCredentialsSchema,
  }),
  z.object({
    name: z.string().trim().min(1, '请输入名称').max(80),
    type: z.literal('aliyun'),
    credentials: AliyunCredentialsSchema,
  }),
  z.object({
    name: z.string().trim().min(1, '请输入名称').max(80),
    type: z.literal('dnspod'),
    credentials: DnspodCredentialsSchema,
  }),
])

export const UpdateDnsProviderSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  credentials: z.record(z.string(), z.string()).optional(),
})

export interface DnsProviderDTO {
  id: string
  name: string
  type: DnsProviderType
  maskedCredentials: Record<string, string>
  ddnsCount: number
  certCount: number
  domainCount: number
  createdAt: string
  updatedAt: string
}

// ===== Managed Root Domains =====
export const CreateManagedDomainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, '请输入有效根域名，例如 example.com'),
  providerId: z.string().min(1, '请选择关联的 DNS 服务商凭据'),
  remark: z.string().trim().max(120).optional().default(''),
})

export const UpdateManagedDomainSchema = z.object({
  providerId: z.string().min(1).optional(),
  remark: z.string().trim().max(120).optional(),
})

export interface ManagedDomainDTO {
  id: string
  domain: string
  providerId: string
  providerName: string
  providerType: DnsProviderType
  remark: string
  ddnsRules: Array<{
    id: string
    name: string
    subdomain: string
    fqdn: string
    recordType: 'A' | 'AAAA'
    lastIp: string | null
    lastStatus: 'idle' | 'ok' | 'error'
    enabled: boolean
  }>
  certificates: Array<{
    id: string
    name: string
    domains: string[]
    status: 'pending' | 'issuing' | 'active' | 'expiring' | 'error'
    daysRemaining: number | null
  }>
  proxyHosts: Array<{
    id: string
    name: string
    domains: string[]
    effectiveHttpsPort: number
    enableHttps: boolean
    enabled: boolean
  }>
  createdAt: string
  updatedAt: string
}

// ===== Auth =====
export const SetupAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, '用户名至少 3 个字符')
    .max(40)
    .regex(/^[a-zA-Z0-9_.-]+$/, '用户名仅支持字母、数字、下划线、点或连字符'),
  password: z.string().min(8, '密码至少 8 位').max(128),
  acmeEmail: z.union([z.literal(''), z.string().email('邮箱格式不正确')]).optional(),
  defaultHttpPort: z.number().int().min(1).max(65535).optional(),
  defaultHttpsPort: z.number().int().min(1).max(65535).optional(),
  setupToken: z.string().trim().max(256).optional(),
})

export const LoginSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名'),
  password: z.string().min(1, '请输入密码'),
})

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码'),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128),
})

export interface AuthStatusDTO {
  initialized: boolean
  authenticated: boolean
  user: { id: string; username: string; role: string } | null
}

// ===== Global Settings =====
export const CaProviderSchema = z.enum([
  'letsencrypt',
  'letsencrypt_staging',
  'zerossl',
])
export type CaProvider = z.infer<typeof CaProviderSchema>

export const CaddyAdminUrlSchema = z
  .string()
  .trim()
  .url('请输入合法的 Caddy Admin URL')
  .refine((val) => {
    try {
      const u = new URL(val)
      return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password
    } catch {
      return false
    }
  }, 'Caddy Admin URL 仅支持不含认证信息的 http:// 或 https:// 地址')

export const GlobalSettingsSchema = z.object({
  defaultHttpPort: z.number().int().min(1).max(65535),
  defaultHttpsPort: z.number().int().min(1).max(65535),
  enableHttpListener: z.boolean(),
  caddyAdminUrl: CaddyAdminUrlSchema,
  acmeEmail: z.union([z.literal(''), z.string().email('邮箱格式不正确')]),
  acmeDefaultCa: CaProviderSchema,
  acmeRenewBeforeDays: z.number().int().min(1).max(60),
  acmeDnsPropagationTimeoutSec: z.number().int().min(15).max(600),
  acmeDnsPropagationDelaySec: z.number().int().min(0).max(120),
  zerosslEabKid: z.string().max(256).optional().default(''),
  zerosslEabHmacKey: z.string().max(512).optional().default(''),
  ddnsDefaultIntervalSec: z.number().int().min(60).max(86400),
})
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>

export const UpdateGlobalSettingsSchema = GlobalSettingsSchema.partial().extend({
  clearZerosslEabHmacKey: z.boolean().optional(),
})
export type UpdateGlobalSettingsInput = z.infer<typeof UpdateGlobalSettingsSchema>

export interface GlobalSettingsDTO extends Omit<GlobalSettings, 'zerosslEabHmacKey'> {
  hasZerosslEabHmacKey: boolean
  zerosslEabHmacKeyMasked: string
}

export const ApplyUpdateSchema = z.object({
  ghProxy: z.string().trim().max(512).optional(),
})

// ===== DDNS =====
export const DdnsRecordTypeSchema = z.enum(['A', 'AAAA'])
export const DdnsIpSourceSchema = z.enum(['public_api', 'interface'])

export const CreateDdnsRuleSchema = z.object({
  name: z.string().trim().min(1, '请输入规则名称').max(80),
  providerId: z.string().min(1, '请选择 DNS 服务商'),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, '请输入有效主域名，例如 example.com'),
  subdomain: z
    .string()
    .trim()
    .toLowerCase()
    .default('@')
    .refine(
      (v) => v === '@' || v === '*' || /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(v),
      '子域名格式无效（支持 @、www、home、* 等）',
    ),
  recordType: DdnsRecordTypeSchema,
  ipSource: DdnsIpSourceSchema.default('public_api'),
  interfaceName: z.string().trim().nullable().optional(),
  ttl: z.number().int().min(60).max(86400).default(300),
  proxied: z.boolean().default(false),
  intervalSec: z.number().int().min(60).max(86400).default(300),
  enabled: z.boolean().default(true),
})

export const UpdateDdnsRuleSchema = CreateDdnsRuleSchema.partial()

export interface DdnsRuleDTO {
  id: string
  name: string
  providerId: string
  providerName?: string
  providerType?: DnsProviderType
  domain: string
  subdomain: string
  fqdn: string
  recordType: 'A' | 'AAAA'
  ipSource: 'public_api' | 'interface'
  interfaceName: string | null
  ttl: number
  proxied: boolean
  intervalSec: number
  enabled: boolean
  lastIp: string | null
  lastStatus: 'idle' | 'ok' | 'error'
  lastError: string | null
  lastCheckedAt: string | null
  lastUpdatedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface DdnsLogDTO {
  id: string
  ruleId: string
  oldIp: string | null
  newIp: string | null
  status: 'updated' | 'unchanged' | 'error'
  message: string
  createdAt: string
}

// ===== Certificates =====
export const CertChallengeTypeSchema = z.enum(['dns-01', 'http-01', 'manual'])
export type CertChallengeType = z.infer<typeof CertChallengeTypeSchema>

export const DomainEntrySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/, '域名格式无效（支持 example.com 或 *.example.com）')

export const CreateCertificateSchema = z
  .object({
    name: z.string().trim().min(1, '请输入证书名称').max(100),
    domains: z.array(DomainEntrySchema).min(1, '至少填写一个域名').max(20),
    challengeType: z.enum(['dns-01', 'http-01']),
    providerId: z.string().nullable().optional(),
    caProvider: CaProviderSchema.default('letsencrypt'),
    autoRenew: z.boolean().default(true),
    renewBeforeDays: z.number().int().min(1).max(60).default(30),
    issueImmediately: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    const hasWildcard = val.domains.some((d) => d.startsWith('*.'))
    if (hasWildcard && val.challengeType !== 'dns-01') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['challengeType'],
        message: '泛域名证书 (*.domain.com) 必须使用 DNS-01 验证方式',
      })
    }
    if (val.challengeType === 'dns-01' && !val.providerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['providerId'],
        message: 'DNS-01 验证必须绑定一个 DNS 服务商凭据',
      })
    }
  })

export const UploadCertificateSchema = z.object({
  name: z.string().trim().min(1, '请输入证书名称').max(100),
  certPem: z.string().min(50, '请粘贴完整的 PEM 证书内容').max(65536, 'PEM 证书内容超过大小限制 (64KB)'),
  keyPem: z.string().min(50, '请粘贴完整的 PEM 私钥内容').max(65536, 'PEM 私钥内容超过大小限制 (64KB)'),
})

export const UpdateCertificateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  autoRenew: z.boolean().optional(),
  renewBeforeDays: z.number().int().min(1).max(60).optional(),
  providerId: z.string().nullable().optional(),
  caProvider: CaProviderSchema.optional(),
})

export interface CertificateDTO {
  id: string
  name: string
  domains: string[]
  challengeType: CertChallengeType
  providerId: string | null
  providerName?: string | null
  caProvider: CaProvider
  autoRenew: boolean
  renewBeforeDays: number
  status: 'pending' | 'issuing' | 'active' | 'expiring' | 'error'
  issuer: string | null
  notBefore: string | null
  notAfter: string | null
  daysRemaining: number | null
  lastError: string | null
  lastRenewedAt: string | null
  certPath: string | null
  keyPath: string | null
  createdAt: string
  updatedAt: string
}

export interface CertLogDTO {
  id: string
  certificateId: string
  action: 'issue' | 'renew' | 'upload'
  status: 'success' | 'error'
  message: string
  createdAt: string
}

// ===== Proxy Hosts =====
export const IpAclModeSchema = z.enum(['none', 'allow', 'deny'])

export const ProxyUpstreamSchema = z
  .string()
  .trim()
  .min(1, '请输入上游目标地址')
  .refine((value) => {
    try {
      const normalized = /^https?:\/\//i.test(value) ? value : `http://${value}`
      const u = new URL(normalized)
      return Boolean(u.hostname)
    } catch {
      return false
    }
  }, '上游地址格式无效，例如 http://127.0.0.1:8080 或 192.168.1.10:8080')

const FORBIDDEN_HEADER_NAMES = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.')
  if (parts.length !== 4) return false
  return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)
}

function isValidIpv6(ip: string): boolean {
  if (!ip.includes(':') || /[^0-9a-fA-F:]/.test(ip)) return false
  const doubleColons = ip.split('::')
  if (doubleColons.length > 2) return false
  const groups = doubleColons.flatMap((side) => (side === '' ? [] : side.split(':')))
  if (groups.some((g) => g.length === 0 || g.length > 4)) return false
  return doubleColons.length === 2 ? groups.length < 8 : groups.length === 8
}

export function isValidIpOrCidr(value: string): boolean {
  const slashIdx = value.indexOf('/')
  const ipPart = slashIdx === -1 ? value : value.slice(0, slashIdx)
  const prefixPart = slashIdx === -1 ? null : value.slice(slashIdx + 1)

  if (prefixPart !== null && !/^(0|[1-9]\d{0,2})$/.test(prefixPart)) {
    return false
  }
  const prefix = prefixPart === null ? null : Number(prefixPart)

  if (isValidIpv4(ipPart)) {
    return prefix === null || (prefix >= 0 && prefix <= 32)
  }
  if (isValidIpv6(ipPart)) {
    return prefix === null || (prefix >= 0 && prefix <= 128)
  }
  return false
}

export const BasicAuthUserInputSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1, '用户名不能为空')
    .max(64)
    .refine((v) => !v.includes(':') && !/[\r\n]/.test(v), '用户名不能包含冒号或换行符'),
  password: z.string().max(128).optional(), // blank when keeping existing hash on update
  passwordHash: z
    .string()
    .regex(BCRYPT_HASH_RE, '无效的 bcrypt 密码哈希格式')
    .optional(),
})

export const CustomHeaderSchema = z.object({
  direction: z.enum(['request', 'response']).default('request'),
  name: z
    .string()
    .trim()
    .min(1, 'Header 名称不能为空')
    .max(100)
    .regex(VALID_HEADER_NAME_RE, 'Header 名称包含非法字符')
    .refine((v) => !FORBIDDEN_HEADER_NAMES.has(v.toLowerCase()), '禁止使用保留字段作为 Header 名称'),
  value: z
    .string()
    .max(1000)
    .refine((v) => !/[\r\n\0]/.test(v), 'Header 值不能包含换行符或空字符'),
})

export const IpCidrSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .refine(
    isValidIpOrCidr,
    '请输入有效的 IPv4/IPv6 地址或 CIDR 网段，例如 192.168.1.0/24',
  )

export const CreateProxyHostSchema = z.object({
  name: z.string().trim().min(1, '请输入站点名称').max(100),
  domains: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, '请输入有效访问域名，例如 app.example.com'),
    )
    .min(1, '至少配置一个访问域名')
    .max(20),
  listenPort: z.number().int().min(1).max(65535).nullable().optional(),
  httpPort: z.number().int().min(1).max(65535).nullable().optional(),
  upstreams: z.array(ProxyUpstreamSchema).min(1, '至少填写一个上游服务地址').max(10),
  enableHttps: z.boolean().default(true),
  forceHttps: z.boolean().default(true),
  certificateId: z.string().nullable().optional(), // null = auto match
  websocketEnabled: z.boolean().default(true),
  sseEnabled: z.boolean().default(false),
  upstreamTlsSkipVerify: z.boolean().default(false),
  customHeaders: z.array(CustomHeaderSchema).default([]),
  basicAuthEnabled: z.boolean().default(false),
  basicAuthUsers: z.array(BasicAuthUserInputSchema).default([]),
  ipAclMode: IpAclModeSchema.default('none'),
  ipAclRules: z.array(IpCidrSchema).default([]),
  enabled: z.boolean().default(true),
})

export const UpdateProxyHostSchema = CreateProxyHostSchema.partial()

export interface ProxyHostDTO {
  id: string
  name: string
  domains: string[]
  listenPort: number | null
  httpPort: number | null
  effectiveHttpsPort: number
  effectiveHttpPort: number
  upstreams: string[]
  enableHttps: boolean
  forceHttps: boolean
  certificateId: string | null
  resolvedCertificateId: string | null
  resolvedCertificateName: string | null
  websocketEnabled: boolean
  sseEnabled: boolean
  upstreamTlsSkipVerify: boolean
  customHeaders: Array<{ direction: 'request' | 'response'; name: string; value: string }>
  basicAuthEnabled: boolean
  basicAuthUsernames: string[]
  ipAclMode: 'none' | 'allow' | 'deny'
  ipAclRules: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface CaddyStatusDTO {
  connected: boolean
  adminUrl: string
  lastSyncAt: string | null
  lastSyncStatus: 'synced' | 'error' | 'never'
  lastSyncError: string | null
  activeRoutesCount: number
  loadedCertsCount: number
}

export interface NetworkInterfaceDTO {
  name: string
  ipv4: string[]
  ipv6: string[]
}

export interface AuditLogDTO {
  id: string
  actor: string
  action: string
  targetType: string
  targetId: string | null
  detail: string
  createdAt: string
}

export interface UpdateCheckDTO {
  currentVersion: string
  latestVersion: string | null
  hasUpdate: boolean
  repo: string
  releaseUrl: string | null
  releaseNotes: string
  publishedAt: string | null
  assetName: string | null
  assetUrl: string | null
  canSelfUpdate: boolean
  checkedAt: string
  error: string | null
}

export interface DashboardOverviewDTO {
  caddy: CaddyStatusDTO
  publicIp: {
    ipv4: string | null
    ipv6: string | null
    checkedAt: string | null
    /** echo services disagreed => proxy / multi-line egress, the shown IP may not be the home IP */
    mismatch: boolean
    mismatchDetail: string | null
  }
  stats: {
    proxiesTotal: number
    proxiesEnabled: number
    ddnsTotal: number
    ddnsHealthy: number
    ddnsError: number
    certsTotal: number
    certsActive: number
    certsExpiring: number
    certsError: number
    providersTotal: number
  }
  alerts: Array<{
    level: 'warning' | 'error'
    category: 'caddy' | 'cert' | 'ddns'
    title: string
    detail: string
  }>
  recentDdnsLogs: Array<DdnsLogDTO & { fqdn: string }>
  recentCertLogs: Array<CertLogDTO & { certName: string }>
  recentAuditLogs: AuditLogDTO[]
}
