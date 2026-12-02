import { desc } from 'drizzle-orm'
import type { CaddyStatusDTO } from '@/lib/schemas'
import { getConfig } from '@/server/config'
import { certificates, getDb, getGlobalSettings, proxyHosts } from '@/server/db'
import type { FetchFn } from '@/server/providers/dns/types'
import { buildCaddyConfig, type CaddyConfigBuildResult } from './caddy.builder'

let syncState: {
  connected: boolean
  lastSyncAt: string | null
  lastSyncStatus: 'synced' | 'error' | 'never'
  lastSyncError: string | null
  activeRoutesCount: number
  loadedCertsCount: number
} = {
  connected: false,
  lastSyncAt: null,
  lastSyncStatus: 'never',
  lastSyncError: null,
  activeRoutesCount: 0,
  loadedCertsCount: 0,
}

export async function generateCurrentCaddyConfig(): Promise<CaddyConfigBuildResult> {
  const db = getDb()
  const cfg = getConfig()
  const [settings, hosts, certs] = await Promise.all([
    getGlobalSettings(),
    db.select().from(proxyHosts).orderBy(desc(proxyHosts.createdAt)),
    db.select().from(certificates).orderBy(desc(certificates.createdAt)),
  ])

  return buildCaddyConfig({
    settings,
    proxyHosts: hosts,
    certificates: certs,
    acmeChallengeUpstream: cfg.acmeChallengeUpstream,
    localCertsDir: cfg.certsDir,
    caddyCertsDir: cfg.caddyCertsDir,
  })
}

export async function syncCaddyConfig(
  fetchImpl: FetchFn = globalThis.fetch,
): Promise<{ ok: boolean; error: string | null; build: CaddyConfigBuildResult }> {
  const settings = await getGlobalSettings()
  const build = await generateCurrentCaddyConfig()
  const adminUrl = settings.caddyAdminUrl.replace(/\/+$/, '')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)

  try {
    const res = await fetchImpl(`${adminUrl}/load`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(build.config),
    })

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '')
      throw new Error(`Caddy /load 失败 (HTTP ${res.status}): ${bodyText || res.statusText}`)
    }

    syncState = {
      connected: true,
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'synced',
      lastSyncError: null,
      activeRoutesCount: build.activeRoutesCount,
      loadedCertsCount: build.loadedCertsCount,
    }
    return { ok: true, error: null, build }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    syncState = {
      connected: false,
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'error',
      lastSyncError: errMsg,
      activeRoutesCount: build.activeRoutesCount,
      loadedCertsCount: build.loadedCertsCount,
    }
    return { ok: false, error: errMsg, build }
  } finally {
    clearTimeout(timer)
  }
}

export async function getCaddyStatus(
  fetchImpl: FetchFn = globalThis.fetch,
): Promise<CaddyStatusDTO> {
  const settings = await getGlobalSettings()
  const adminUrl = settings.caddyAdminUrl.replace(/\/+$/, '')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2000)
  let connected = false

  try {
    const res = await fetchImpl(`${adminUrl}/config/`, {
      method: 'GET',
      signal: controller.signal,
    })
    connected = res.ok
  } catch {
    connected = false
  } finally {
    clearTimeout(timer)
  }

  syncState.connected = connected
  return {
    connected,
    adminUrl,
    lastSyncAt: syncState.lastSyncAt,
    lastSyncStatus: syncState.lastSyncStatus,
    lastSyncError: syncState.lastSyncError,
    activeRoutesCount: syncState.activeRoutesCount,
    loadedCertsCount: syncState.loadedCertsCount,
  }
}
