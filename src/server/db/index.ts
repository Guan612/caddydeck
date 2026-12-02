import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { eq } from 'drizzle-orm'
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy'
import type { GlobalSettings } from '@/lib/schemas'
import { getConfig } from '../config'
import * as schema from './schema'

export * from './schema'

const DEFAULT_SETTINGS_KEY = 'global'

export type AppDb = SqliteRemoteDatabase<typeof schema>

let rawSqlite: DatabaseSync | null = null
let drizzleDb: AppDb | null = null

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`
}

export function nowIso(): string {
  return new Date().toISOString()
}

function sanitizeParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null
    if (typeof p === 'boolean') return p ? 1 : 0
    if (p instanceof Date) return p.getTime()
    if (typeof p === 'string' || typeof p === 'number' || typeof p === 'bigint') return p
    if (p instanceof Uint8Array) return p
    return JSON.stringify(p)
  })
}

function executeOnSqlite(
  sqlite: DatabaseSync,
  sqlStr: string,
  params: unknown[],
  method: 'run' | 'all' | 'values' | 'get',
): { rows: unknown[] } {
  const stmt = sqlite.prepare(sqlStr)
  const bound = sanitizeParams(params)

  if (method === 'run') {
    stmt.run(...bound)
    return { rows: [] }
  }

  const hasReturnArrays = typeof (stmt as unknown as { setReturnArrays?: (v: boolean) => void }).setReturnArrays === 'function'
  if (hasReturnArrays) {
    ;(stmt as unknown as { setReturnArrays: (v: boolean) => void }).setReturnArrays(true)
  }

  if (method === 'get') {
    const row = stmt.get(...bound)
    if (!row) {
      return { rows: undefined as unknown as unknown[] }
    }
    const arr = Array.isArray(row) ? row : Object.values(row as Record<string, unknown>)
    return { rows: arr }
  }

  const allRows = stmt.all(...bound)
  const mapped = allRows.map((row) =>
    Array.isArray(row) ? row : Object.values(row as Record<string, unknown>),
  )
  return { rows: mapped }
}

export function getDb(): AppDb {
  if (drizzleDb) return drizzleDb

  const cfg = getConfig()
  fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true })
  fs.mkdirSync(cfg.certsDir, { recursive: true })
  fs.mkdirSync(cfg.acmeDir, { recursive: true })

  const sqlite = new DatabaseSync(cfg.dbPath)
  sqlite.exec('PRAGMA journal_mode = WAL;')
  sqlite.exec('PRAGMA foreign_keys = ON;')
  sqlite.exec('PRAGMA busy_timeout = 5000;')
  ensureSchemaCreated(sqlite)

  rawSqlite = sqlite
  drizzleDb = drizzle(
    async (sqlStr, params, method) => executeOnSqlite(sqlite, sqlStr, params, method),
    async (queries) =>
      queries.map((q) => {
        const res = executeOnSqlite(sqlite, q.sql, q.params, q.method)
        if (q.method === 'get') {
          return { rows: res.rows ? [res.rows] : [] }
        }
        return res
      }),
    { schema },
  )

  return drizzleDb
}

export function closeDb(): void {
  if (rawSqlite) {
    try {
      rawSqlite.close()
    } catch {
      // ignore close errors
    }
    rawSqlite = null
  }
  drizzleDb = null
}

function ensureSchemaCreated(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      email_verified INTEGER NOT NULL DEFAULT 0,
      image TEXT,
      username TEXT UNIQUE,
      display_username TEXT,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_session_user_id ON session(user_id);

    CREATE TABLE IF NOT EXISTS account (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      access_token TEXT,
      refresh_token TEXT,
      id_token TEXT,
      access_token_expires_at INTEGER,
      refresh_token_expires_at INTEGER,
      scope TEXT,
      password TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_account_user_id ON account(user_id);

    CREATE TABLE IF NOT EXISTS verification (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_verification_identifier ON verification(identifier);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dns_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('cloudflare', 'aliyun', 'dnspod')),
      credentials_encrypted TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ddns_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      provider_id TEXT NOT NULL REFERENCES dns_providers(id) ON DELETE RESTRICT,
      domain TEXT NOT NULL,
      subdomain TEXT NOT NULL DEFAULT '@',
      record_type TEXT NOT NULL CHECK (record_type IN ('A', 'AAAA')),
      ip_source TEXT NOT NULL DEFAULT 'public_api' CHECK (ip_source IN ('public_api', 'interface')),
      interface_name TEXT,
      ttl INTEGER NOT NULL DEFAULT 300,
      proxied INTEGER NOT NULL DEFAULT 0,
      interval_sec INTEGER NOT NULL DEFAULT 300,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_ip TEXT,
      last_status TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'ok', 'error')),
      last_error TEXT,
      last_checked_at TEXT,
      last_updated_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ddns_logs (
      id TEXT PRIMARY KEY,
      rule_id TEXT NOT NULL REFERENCES ddns_rules(id) ON DELETE CASCADE,
      old_ip TEXT,
      new_ip TEXT,
      status TEXT NOT NULL CHECK (status IN ('updated', 'unchanged', 'error')),
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ddns_logs_rule_created ON ddns_logs(rule_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS certificates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      domains_json TEXT NOT NULL,
      challenge_type TEXT NOT NULL CHECK (challenge_type IN ('dns-01', 'http-01', 'manual')),
      provider_id TEXT REFERENCES dns_providers(id) ON DELETE SET NULL,
      ca_provider TEXT NOT NULL DEFAULT 'letsencrypt' CHECK (ca_provider IN ('letsencrypt', 'letsencrypt_staging', 'zerossl')),
      auto_renew INTEGER NOT NULL DEFAULT 1,
      renew_before_days INTEGER NOT NULL DEFAULT 30,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issuing', 'active', 'expiring', 'error')),
      issuer TEXT,
      not_before TEXT,
      not_after TEXT,
      last_error TEXT,
      last_renewed_at TEXT,
      cert_path TEXT,
      key_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cert_logs (
      id TEXT PRIMARY KEY,
      certificate_id TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('issue', 'renew', 'upload')),
      status TEXT NOT NULL CHECK (status IN ('success', 'error')),
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cert_logs_cert_created ON cert_logs(certificate_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS proxy_hosts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      domains_json TEXT NOT NULL,
      listen_port INTEGER,
      http_port INTEGER,
      upstreams_json TEXT NOT NULL,
      enable_https INTEGER NOT NULL DEFAULT 1,
      force_https INTEGER NOT NULL DEFAULT 1,
      certificate_id TEXT REFERENCES certificates(id) ON DELETE SET NULL,
      websocket_enabled INTEGER NOT NULL DEFAULT 1,
      sse_enabled INTEGER NOT NULL DEFAULT 0,
      upstream_tls_skip_verify INTEGER NOT NULL DEFAULT 0,
      custom_headers_json TEXT NOT NULL DEFAULT '[]',
      basic_auth_enabled INTEGER NOT NULL DEFAULT 0,
      basic_auth_users_json TEXT NOT NULL DEFAULT '[]',
      ip_acl_mode TEXT NOT NULL DEFAULT 'none' CHECK (ip_acl_mode IN ('none', 'allow', 'deny')),
      ip_acl_rules_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      detail TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
  `)
}

export function getDefaultGlobalSettings(): GlobalSettings {
  const cfg = getConfig()
  return {
    defaultHttpPort: 80,
    defaultHttpsPort: 443,
    enableHttpListener: true,
    caddyAdminUrl: cfg.caddyAdminUrl,
    acmeEmail: '',
    acmeDefaultCa: 'letsencrypt',
    acmeRenewBeforeDays: 30,
    acmeDnsPropagationTimeoutSec: 120,
    acmeDnsPropagationDelaySec: 10,
    zerosslEabKid: '',
    zerosslEabHmacKey: '',
    ddnsDefaultIntervalSec: 300,
  }
}

export async function getGlobalSettings(): Promise<GlobalSettings> {
  const db = getDb()
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, DEFAULT_SETTINGS_KEY))
    .limit(1)

  const defaults = getDefaultGlobalSettings()
  if (rows.length === 0) return defaults

  try {
    const parsed = JSON.parse(rows[0].valueJson) as Partial<GlobalSettings>
    return { ...defaults, ...parsed }
  } catch {
    return defaults
  }
}

export async function saveGlobalSettings(partial: Partial<GlobalSettings>): Promise<GlobalSettings> {
  const db = getDb()
  const merged = { ...(await getGlobalSettings()), ...partial }
  const now = nowIso()
  await db
    .insert(schema.settings)
    .values({
      key: DEFAULT_SETTINGS_KEY,
      valueJson: JSON.stringify(merged),
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: {
        valueJson: JSON.stringify(merged),
        updatedAt: now,
      },
    })
  return merged
}

export async function recordAuditLog(params: {
  actor: string
  action: string
  targetType: string
  targetId?: string | null
  detail: string
}): Promise<void> {
  const db = getDb()
  await db.insert(schema.auditLogs).values({
    id: newId('aud'),
    actor: params.actor,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId ?? null,
    detail: params.detail,
    createdAt: nowIso(),
  })
}
