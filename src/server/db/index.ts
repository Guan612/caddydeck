import crypto from 'node:crypto'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { eq } from 'drizzle-orm'
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy'
import { maskSecret } from '@/lib/format'
import type {
  GlobalSettings,
  GlobalSettingsDTO,
  UpdateGlobalSettingsInput,
} from '@/lib/schemas'
import { getConfig } from '../config'
import { decryptJson, encryptJson, ensureSecureDir, ensureSecureFile } from './crypto'
import { runDatabaseMigrations } from './migrations'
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

  const hasReturnArrays =
    typeof (stmt as unknown as { setReturnArrays?: (v: boolean) => void }).setReturnArrays ===
    'function'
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
  ensureSecureDir(path.dirname(cfg.dbPath))
  ensureSecureDir(cfg.certsDir)
  ensureSecureDir(cfg.acmeDir)

  const sqlite = new DatabaseSync(cfg.dbPath)
  sqlite.exec('PRAGMA journal_mode = WAL;')
  sqlite.exec('PRAGMA foreign_keys = ON;')
  sqlite.exec('PRAGMA busy_timeout = 5000;')
  runDatabaseMigrations(sqlite, cfg.dbPath)

  ensureSecureFile(cfg.dbPath)
  ensureSecureFile(`${cfg.dbPath}-wal`)
  ensureSecureFile(`${cfg.dbPath}-shm`)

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

interface StoredGlobalSettings extends Omit<GlobalSettings, 'zerosslEabHmacKey'> {
  zerosslEabHmacKeyEncrypted?: string
}

export function toPublicGlobalSettingsDTO(settings: GlobalSettings): GlobalSettingsDTO {
  const { zerosslEabHmacKey, ...rest } = settings
  const trimmed = (zerosslEabHmacKey || '').trim()
  return {
    ...rest,
    hasZerosslEabHmacKey: trimmed.length > 0,
    zerosslEabHmacKeyMasked: trimmed ? maskSecret(trimmed) : '',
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
    const parsed = JSON.parse(rows[0].valueJson) as Partial<StoredGlobalSettings>
    let decryptedHmac = ''
    if (parsed.zerosslEabHmacKeyEncrypted) {
      try {
        decryptedHmac = decryptJson<{ value: string }>(parsed.zerosslEabHmacKeyEncrypted).value
      } catch {
        decryptedHmac = ''
      }
    }
    const { zerosslEabHmacKeyEncrypted: _ignored, ...rest } = parsed
    return { ...defaults, ...rest, zerosslEabHmacKey: decryptedHmac }
  } catch {
    return defaults
  }
}

export async function saveGlobalSettings(
  partial: UpdateGlobalSettingsInput,
): Promise<GlobalSettings> {
  const db = getDb()
  const current = await getGlobalSettings()
  const { clearZerosslEabHmacKey, zerosslEabHmacKey, ...restPatch } = partial

  let nextHmacKey = current.zerosslEabHmacKey
  if (clearZerosslEabHmacKey) {
    nextHmacKey = ''
  } else if (typeof zerosslEabHmacKey === 'string' && zerosslEabHmacKey.trim().length > 0) {
    nextHmacKey = zerosslEabHmacKey.trim()
  }

  const merged: GlobalSettings = {
    ...current,
    ...restPatch,
    zerosslEabHmacKey: nextHmacKey,
  }

  const { zerosslEabHmacKey: secretValue, ...plainFields } = merged
  const stored: StoredGlobalSettings = {
    ...plainFields,
    ...(secretValue
      ? { zerosslEabHmacKeyEncrypted: encryptJson({ value: secretValue }) }
      : {}),
  }

  const now = nowIso()
  await db
    .insert(schema.settings)
    .values({
      key: DEFAULT_SETTINGS_KEY,
      valueJson: JSON.stringify(stored),
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: {
        valueJson: JSON.stringify(stored),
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
