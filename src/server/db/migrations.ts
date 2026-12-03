import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { ensureSecureFile } from './crypto'
import {
  BUNDLED_DRIZZLE_MIGRATIONS,
  type BundledDrizzleMigration,
} from './drizzle-migrations.generated'

function backupDatabaseBeforeMigration(dbPath: string, appliedCount: number): string | null {
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) return null
  const stat = fs.statSync(dbPath)
  if (stat.size === 0) return null

  const dir = path.dirname(dbPath)
  const base = path.basename(dbPath)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = path.join(dir, `${base}.bak-m${appliedCount}-${stamp}`)
  fs.copyFileSync(dbPath, backupPath)
  ensureSecureFile(backupPath)

  // Keep only the 5 most recent migration backups
  const backups = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${base}.bak-m`))
    .sort()
  while (backups.length > 5) {
    const oldest = backups.shift()
    if (oldest) {
      fs.rmSync(path.join(dir, oldest), { force: true })
    }
  }
  return backupPath
}

function makeBaselineStatementIdempotent(stmt: string): string {
  return stmt
    .replace(/^CREATE TABLE (?!IF NOT EXISTS)/i, 'CREATE TABLE IF NOT EXISTS ')
    .replace(/^CREATE UNIQUE INDEX (?!IF NOT EXISTS)/i, 'CREATE UNIQUE INDEX IF NOT EXISTS ')
    .replace(/^CREATE INDEX (?!IF NOT EXISTS)/i, 'CREATE INDEX IF NOT EXISTS ')
}

/**
 * Runs Drizzle Kit generated SQL migrations embedded in the bundle/binary.
 * - Uses Drizzle's standard `__drizzle_migrations` tracking table.
 * - Automatically creates a backup before applying pending migrations to an existing DB.
 * - Safely adopts pre-Drizzle v1.0.0 databases by applying the baseline migration with IF NOT EXISTS.
 * - Executes each migration inside a SQLite transaction with automatic ROLLBACK on failure.
 */
export function runDatabaseMigrations(
  db: DatabaseSync,
  dbPath?: string,
  migrations: BundledDrizzleMigration[] = BUNDLED_DRIZZLE_MIGRATIONS,
): { applied: string[]; backupPath: string | null } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash text NOT NULL,
      created_at numeric
    );
  `)

  const existingRows = db
    .prepare('SELECT id, hash, created_at FROM "__drizzle_migrations" ORDER BY created_at DESC')
    .all() as Array<{ id: number; hash: string; created_at: number }>

  const appliedHashes = new Set(existingRows.map((r) => r.hash))
  const lastCreatedAt = existingRows.length > 0 ? Number(existingRows[0].created_at) : -1

  // Detect pre-v1.1.0 databases created before __drizzle_migrations was introduced
  const hasPreExistingTables =
    existingRows.length === 0 &&
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dns_providers'")
      .all().length > 0

  const pending = migrations.filter(
    (m) => !appliedHashes.has(m.hash) && m.folderMillis > lastCreatedAt,
  )

  if (pending.length === 0) {
    return { applied: [], backupPath: null }
  }

  let backupPath: string | null = null
  if (dbPath && (existingRows.length > 0 || hasPreExistingTables)) {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
      backupPath = backupDatabaseBeforeMigration(dbPath, existingRows.length)
      if (backupPath) {
        console.log(`[DB] Drizzle 自动迁移前已备份数据库: ${backupPath}`)
      }
    } catch (err) {
      console.warn('[DB] 迁移前备份跳过:', err)
    }
  }

  const recordStmt = db.prepare(
    'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
  )
  const appliedTags: string[] = []

  for (let i = 0; i < pending.length; i += 1) {
    const migration = pending[i]
    const isBaselineAdoption = hasPreExistingTables && i === 0 && migration.tag.startsWith('0000_')

    db.exec('BEGIN IMMEDIATE;')
    try {
      for (const rawStmt of migration.sql) {
        const stmt = isBaselineAdoption ? makeBaselineStatementIdempotent(rawStmt) : rawStmt
        db.exec(stmt)
      }
      recordStmt.run(migration.hash, migration.folderMillis)
      db.exec('COMMIT;')
      appliedTags.push(migration.tag)
    } catch (err) {
      db.exec('ROLLBACK;')
      throw new Error(
        `Drizzle 数据库迁移 ${migration.tag} 失败，已回滚事务: ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    }
  }

  if (appliedTags.length > 0 && process.env.VITEST !== 'true') {
    console.log(`[DB] Drizzle 自动迁移完成: ${appliedTags.join(', ')}`)
  }

  return { applied: appliedTags, backupPath }
}
