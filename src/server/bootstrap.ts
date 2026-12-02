import { closeDb, getDb } from './db'
import {
  checkAndRenewExpiringCertificates,
  startAcmeRenewalScheduler,
  stopAcmeRenewalScheduler,
} from './services/acme.service'
import { syncCaddyConfig } from './services/caddy.service'
import { startDdnsScheduler, stopDdnsScheduler } from './services/ddns.service'
import { refreshPublicIpSnapshot } from './services/ip-detector'

declare global {
  var __dpdBootstrapStarted: boolean | undefined
  var __dpdShutdownRegistered: boolean | undefined
}

export function ensureBackgroundServicesStarted(): void {
  if (process.env.VITEST === 'true' || process.env.DISABLE_SCHEDULERS === 'true') {
    return
  }
  if (globalThis.__dpdBootstrapStarted) return
  globalThis.__dpdBootstrapStarted = true

  // Initialize database schema immediately
  getDb()

  // Start background schedulers
  startDdnsScheduler()
  startAcmeRenewalScheduler()

  // Initial non-blocking boot syncs
  void (async () => {
    try {
      const res = await syncCaddyConfig()
      if (res.ok) {
        console.log(
          `[Caddy] 初始配置同步成功 (${res.build.activeRoutesCount} 条路由, ${res.build.loadedCertsCount} 本证书)`,
        )
      } else {
        console.warn(`[Caddy] 启动时未连接至 Caddy Admin API: ${res.error}`)
      }
    } catch (err) {
      console.warn('[Caddy] 启动同步跳过:', err)
    }

    try {
      await refreshPublicIpSnapshot(true)
    } catch {
      // ignore offline startup
    }
  })()

  // Delayed initial renewal check (15s after boot)
  const bootRenewTimer = setTimeout(() => {
    void checkAndRenewExpiringCertificates()
  }, 15_000)
  bootRenewTimer.unref?.()

  if (!globalThis.__dpdShutdownRegistered) {
    globalThis.__dpdShutdownRegistered = true
    const shutdown = () => {
      stopBackgroundServices()
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
  }
}

export function stopBackgroundServices(): void {
  stopDdnsScheduler()
  stopAcmeRenewalScheduler()
  closeDb()
  globalThis.__dpdBootstrapStarted = false
}
