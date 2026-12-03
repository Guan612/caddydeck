import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { runDatabaseMigrations } from '@/server/db/migrations'
import {
  checkForUpdate,
  compareSemver,
  resetUpdateCacheForTests,
} from '@/server/services/update.service'

describe('Semver comparison & GitHub release update check', () => {
  it('compares semantic versions accurately including multi-digit minor/patch', () => {
    expect(compareSemver('1.1.0', '1.0.0')).toBeGreaterThan(0)
    expect(compareSemver('v1.10.0', 'v1.2.0')).toBeGreaterThan(0)
    expect(compareSemver('v1.1.0', '1.1.0')).toBe(0)
    expect(compareSemver('1.0.9', '1.1.0')).toBeLessThan(0)
    expect(compareSemver('2.0.0', '1.99.99')).toBeGreaterThan(0)
  })

  it('detects newer GitHub release and extracts binary asset URL', async () => {
    resetUpdateCacheForTests()
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v9.9.9',
          html_url: 'https://github.com/Guan612/caddydeck/releases/tag/v9.9.9',
          body: '## Changes\n- New features',
          published_at: '2026-12-02T12:00:00Z',
          assets: [
            {
              name: 'ddns-proxy-dashboard-linux-x64',
              browser_download_url:
                'https://github.com/Guan612/caddydeck/releases/download/v9.9.9/ddns-proxy-dashboard-linux-x64',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )

    const info = await checkForUpdate({
      force: true,
      fetchImpl: mockFetch as typeof globalThis.fetch,
    })
    expect(info.error).toBeNull()
    expect(info.latestVersion).toBe('9.9.9')
    expect(info.hasUpdate).toBe(true)
    expect(info.releaseNotes).toContain('New features')
  })

  it('gracefully reports rate-limit 403 with retry hint when fallback also fails', async () => {
    resetUpdateCacheForTests()
    const mockFetch = async () => new Response('Rate limited', { status: 403 })
    const info = await checkForUpdate({
      force: true,
      fetchImpl: mockFetch as typeof globalThis.fetch,
    })
    expect(info.error).toContain('403')
    expect(info.error).toContain('请稍后再试')
    expect(info.hasUpdate).toBe(false)
  })

  it('falls back to github.com releases/latest 302 redirect when API returns 403', async () => {
    resetUpdateCacheForTests()
    const mockFetch = async (url: string | URL) => {
      const s = String(url)
      if (s.includes('api.github.com')) {
        return new Response('API rate limit exceeded', { status: 403 })
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location: 'https://github.com/Guan612/caddydeck/releases/tag/v9.8.7',
        },
      })
    }

    const info = await checkForUpdate({
      force: true,
      fetchImpl: mockFetch as typeof globalThis.fetch,
    })
    expect(info.error).toBeNull()
    expect(info.latestVersion).toBe('9.8.7')
    expect(info.hasUpdate).toBe(true)
    expect(info.releaseUrl).toBe('https://github.com/Guan612/caddydeck/releases/tag/v9.8.7')
  })
})

describe('Drizzle automatic SQLite migrations', () => {
  it('applies embedded Drizzle migrations on a fresh database and is idempotent', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-mig-fresh-'))
    const dbPath = path.join(tmpDir, 'test.sqlite')
    const sqlite = new DatabaseSync(dbPath)
    try {
      const first = runDatabaseMigrations(sqlite, dbPath)
      expect(first.applied.length).toBeGreaterThanOrEqual(1)
      expect(first.backupPath).toBeNull()

      const second = runDatabaseMigrations(sqlite, dbPath)
      expect(second.applied).toEqual([])
    } finally {
      sqlite.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('safely upgrades a legacy v1.0.0 database, creates automatic backup, and runs future ALTER migrations', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-mig-legacy-'))
    const dbPath = path.join(tmpDir, 'legacy.sqlite')
    const sqlite = new DatabaseSync(dbPath)
    try {
      // Simulate pre-v1.1.0 DB: dns_providers exists with data, but NO __drizzle_migrations and NO managed_domains
      sqlite.exec(`
        CREATE TABLE dns_providers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          credentials_encrypted TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO dns_providers VALUES ('dns_1', 'CF', 'cloudflare', 'v1:x', '2026-01-01', '2026-01-01');
      `)

      const res = runDatabaseMigrations(sqlite, dbPath)
      expect(res.applied).toContain('0000_init')
      expect(res.backupPath).not.toBeNull()
      expect(fs.existsSync(res.backupPath!)).toBe(true)

      // Existing data preserved & new managed_domains table created
      const providers = sqlite.prepare('SELECT id, name FROM dns_providers').all() as Array<{
        id: string
        name: string
      }>
      expect(providers).toEqual([{ id: 'dns_1', name: 'CF' }])

      const tables = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='managed_domains'")
        .all()
      expect(tables.length).toBe(1)

      // Simulate a future Drizzle migration (0001) adding a column via ALTER TABLE
      const futureRes = runDatabaseMigrations(sqlite, dbPath, [
        {
          tag: '0001_add_domain_tags',
          folderMillis: Date.now() + 10_000,
          hash: 'future_hash_0001',
          sql: ['ALTER TABLE `managed_domains` ADD `tags` text DEFAULT \'\' NOT NULL;'],
        },
      ])
      expect(futureRes.applied).toEqual(['0001_add_domain_tags'])
      const cols = sqlite.prepare('PRAGMA table_info("managed_domains")').all() as Array<{
        name: string
      }>
      expect(cols.some((c) => c.name === 'tags')).toBe(true)
    } finally {
      sqlite.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
