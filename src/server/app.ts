import { Hono } from 'hono'
import { ensureBackgroundServicesStarted } from './bootstrap'
import { authRoutes } from './routes/auth'
import { certificateRoutes } from './routes/certificates'
import { dashboardRoutes } from './routes/dashboard'
import { ddnsRoutes } from './routes/ddns'
import { domainRoutes } from './routes/domains'
import { providerRoutes } from './routes/providers'
import { proxyRoutes } from './routes/proxies'
import { settingsRoutes } from './routes/settings'
import { csrfProtectionMiddleware, securityHeadersMiddleware } from './security'
import { getHttp01ChallengeResponse } from './services/acme.service'
import { getAppVersion } from './services/update.service'

export function createHonoApp() {
  const app = new Hono()

  app.use('*', securityHeadersMiddleware)
  app.use('/api/*', csrfProtectionMiddleware)

  app.onError((err, c) => {
    console.error('[API Error]', err)
    const exposeDetails = process.env.VITEST === 'true' || process.env.NODE_ENV === 'development'
    return c.json(
      { error: exposeDetails && err instanceof Error ? err.message : '服务器内部错误' },
      500,
    )
  })

  // Healthcheck for Docker & systemd
  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      service: 'ddns-proxy-dashboard',
      version: getAppVersion(),
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    })
  })

  // ACME HTTP-01 challenge endpoint (proxied from Caddy :80/.well-known/acme-challenge/*)
  app.get('/.well-known/acme-challenge/:token', (c) => {
    const token = c.req.param('token')
    const keyAuth = getHttp01ChallengeResponse(token)
    if (!keyAuth) {
      return c.text('ACME challenge token not found', 404)
    }
    return c.text(keyAuth, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    })
  })

  app.route('/api/auth', authRoutes)
  app.route('/api/providers', providerRoutes)
  app.route('/api/domains', domainRoutes)
  app.route('/api/ddns', ddnsRoutes)
  app.route('/api/certificates', certificateRoutes)
  app.route('/api/proxies', proxyRoutes)
  app.route('/api/settings', settingsRoutes)
  app.route('/api/dashboard', dashboardRoutes)

  return app
}

export type HonoAppType = ReturnType<typeof createHonoApp>

let singletonApp: HonoAppType | null = null

export function getHonoApp(): HonoAppType {
  ensureBackgroundServicesStarted()
  if (!singletonApp) {
    singletonApp = createHonoApp()
  }
  return singletonApp
}
