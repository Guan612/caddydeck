import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { CaProvider, CertChallengeType, DnsProviderType } from '@/lib/schemas'

// ===== Better Auth Core + Username Plugin Tables =====
export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  username: text('username').unique(),
  displayUsername: text('display_username'),
  role: text('role').notNull().default('admin'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
})

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('idx_session_user_id').on(table.userId)],
)

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('idx_account_user_id').on(table.userId)],
)

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }),
  },
  (table) => [index('idx_verification_identifier').on(table.identifier)],
)

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const dnsProviders = sqliteTable('dns_providers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').$type<DnsProviderType>().notNull(),
  credentialsEncrypted: text('credentials_encrypted').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const managedDomains = sqliteTable('managed_domains', {
  id: text('id').primaryKey(),
  domain: text('domain').notNull().unique(),
  providerId: text('provider_id')
    .notNull()
    .references(() => dnsProviders.id, { onDelete: 'restrict' }),
  remark: text('remark').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const ddnsRules = sqliteTable('ddns_rules', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  providerId: text('provider_id')
    .notNull()
    .references(() => dnsProviders.id, { onDelete: 'restrict' }),
  domain: text('domain').notNull(),
  subdomain: text('subdomain').notNull().default('@'),
  recordType: text('record_type').$type<'A' | 'AAAA'>().notNull(),
  ipSource: text('ip_source').$type<'public_api' | 'interface'>().notNull().default('public_api'),
  interfaceName: text('interface_name'),
  ttl: integer('ttl').notNull().default(300),
  proxied: integer('proxied', { mode: 'boolean' }).notNull().default(false),
  intervalSec: integer('interval_sec').notNull().default(300),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastIp: text('last_ip'),
  lastStatus: text('last_status').$type<'idle' | 'ok' | 'error'>().notNull().default('idle'),
  lastError: text('last_error'),
  lastCheckedAt: text('last_checked_at'),
  lastUpdatedAt: text('last_updated_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const ddnsLogs = sqliteTable(
  'ddns_logs',
  {
    id: text('id').primaryKey(),
    ruleId: text('rule_id')
      .notNull()
      .references(() => ddnsRules.id, { onDelete: 'cascade' }),
    oldIp: text('old_ip'),
    newIp: text('new_ip'),
    status: text('status').$type<'updated' | 'unchanged' | 'error'>().notNull(),
    message: text('message').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_ddns_logs_rule_created').on(table.ruleId, table.createdAt)],
)

export const certificates = sqliteTable('certificates', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  domains: text('domains_json', { mode: 'json' }).$type<string[]>().notNull(),
  challengeType: text('challenge_type').$type<CertChallengeType>().notNull(),
  providerId: text('provider_id').references(() => dnsProviders.id, { onDelete: 'set null' }),
  caProvider: text('ca_provider').$type<CaProvider>().notNull().default('letsencrypt'),
  autoRenew: integer('auto_renew', { mode: 'boolean' }).notNull().default(true),
  renewBeforeDays: integer('renew_before_days').notNull().default(30),
  status: text('status')
    .$type<'pending' | 'issuing' | 'active' | 'expiring' | 'error'>()
    .notNull()
    .default('pending'),
  issuer: text('issuer'),
  notBefore: text('not_before'),
  notAfter: text('not_after'),
  lastError: text('last_error'),
  lastRenewedAt: text('last_renewed_at'),
  certPath: text('cert_path'),
  keyPath: text('key_path'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const certLogs = sqliteTable(
  'cert_logs',
  {
    id: text('id').primaryKey(),
    certificateId: text('certificate_id')
      .notNull()
      .references(() => certificates.id, { onDelete: 'cascade' }),
    action: text('action').$type<'issue' | 'renew' | 'upload'>().notNull(),
    status: text('status').$type<'success' | 'error'>().notNull(),
    message: text('message').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_cert_logs_cert_created').on(table.certificateId, table.createdAt)],
)

export interface StoredBasicAuthUser {
  username: string
  passwordHash: string
}

export interface StoredCustomHeader {
  direction: 'request' | 'response'
  name: string
  value: string
}

export const proxyHosts = sqliteTable('proxy_hosts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  domains: text('domains_json', { mode: 'json' }).$type<string[]>().notNull(),
  listenPort: integer('listen_port'),
  httpPort: integer('http_port'),
  upstreams: text('upstreams_json', { mode: 'json' }).$type<string[]>().notNull(),
  enableHttps: integer('enable_https', { mode: 'boolean' }).notNull().default(true),
  forceHttps: integer('force_https', { mode: 'boolean' }).notNull().default(true),
  certificateId: text('certificate_id').references(() => certificates.id, { onDelete: 'set null' }),
  websocketEnabled: integer('websocket_enabled', { mode: 'boolean' }).notNull().default(true),
  sseEnabled: integer('sse_enabled', { mode: 'boolean' }).notNull().default(false),
  upstreamTlsSkipVerify: integer('upstream_tls_skip_verify', { mode: 'boolean' })
    .notNull()
    .default(false),
  customHeaders: text('custom_headers_json', { mode: 'json' })
    .$type<StoredCustomHeader[]>()
    .notNull()
    .$defaultFn(() => []),
  basicAuthEnabled: integer('basic_auth_enabled', { mode: 'boolean' }).notNull().default(false),
  basicAuthUsers: text('basic_auth_users_json', { mode: 'json' })
    .$type<StoredBasicAuthUser[]>()
    .notNull()
    .$defaultFn(() => []),
  ipAclMode: text('ip_acl_mode').$type<'none' | 'allow' | 'deny'>().notNull().default('none'),
  ipAclRules: text('ip_acl_rules_json', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .$defaultFn(() => []),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    detail: text('detail').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_audit_logs_created').on(table.createdAt)],
)

export type UserRecord = typeof user.$inferSelect
export type DnsProviderRecord = typeof dnsProviders.$inferSelect
export type ManagedDomainRecord = typeof managedDomains.$inferSelect
export type DdnsRuleRecord = typeof ddnsRules.$inferSelect
export type DdnsLogRecord = typeof ddnsLogs.$inferSelect
export type CertificateRecord = typeof certificates.$inferSelect
export type CertLogRecord = typeof certLogs.$inferSelect
export type ProxyHostRecord = typeof proxyHosts.$inferSelect
export type AuditLogRecord = typeof auditLogs.$inferSelect
