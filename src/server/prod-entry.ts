import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createHonoApp } from './app'
import { ensureBackgroundServicesStarted } from './bootstrap'
import { isCliInvocation, runCliAndExit } from './cli'
import { getConfig } from './config'
import { serveDualStack } from './listener'
import { securityHeadersMiddleware } from './security'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// When bundled to dist/prod-server.mjs, __dirname is dist/
const distDir = __dirname
const clientDir = path.join(distDir, 'client')
const tanstackServerPath = path.join(distDir, 'server', 'server.js')

async function main() {
  if (isCliInvocation()) {
    await runCliAndExit()
    return
  }

  const cfg = getConfig()

  // Boot SQLite, Caddy initial sync, DDNS scheduler, and ACME renewal scheduler immediately
  ensureBackgroundServicesStarted()

  const tanstackModule = (await import(pathToFileURL(tanstackServerPath).href)) as {
    default: { fetch: (req: Request) => Promise<Response> | Response }
  }
  const tanstackHandler = tanstackModule.default

  const rootApp = new Hono()
  rootApp.use('*', securityHeadersMiddleware)

  // Mount Hono API & ACME HTTP-01 routes directly
  const apiApp = createHonoApp()
  rootApp.all('/api/*', (c) => apiApp.fetch(c.req.raw))
  rootApp.all('/.well-known/acme-challenge/*', (c) => apiApp.fetch(c.req.raw))

  // Serve compiled TanStack Start static client assets from dist/client
  rootApp.use(
    '/assets/*',
    serveStatic({
      root: path.relative(process.cwd(), clientDir) || './dist/client',
    }),
  )
  rootApp.use(
    '/favicon.svg',
    serveStatic({
      root: path.relative(process.cwd(), clientDir) || './dist/client',
    }),
  )
  rootApp.use(
    '/favicon.ico',
    serveStatic({
      root: path.relative(process.cwd(), clientDir) || './dist/client',
    }),
  )

  // Delegate all page/SSR requests to TanStack Start server handler
  rootApp.all('*', (c) => tanstackHandler.fetch(c.req.raw))

  serveDualStack(
    rootApp,
    { host: cfg.host, port: cfg.port },
    (info) => {
      const displayHost =
        info.address === '::' || info.address === '0.0.0.0' ? '127.0.0.1' : info.address
      const dualStack = info.address === '::' ? ' (IPv4 + IPv6 双栈)' : ''
      console.log(
        `[DDNS Proxy Dashboard] 已启动${dualStack}: http://${displayHost}:${info.port}`,
      )
      console.log(`[DDNS Proxy Dashboard] 数据目录: ${cfg.dataDir}`)
      console.log(`[DDNS Proxy Dashboard] Caddy Admin API: ${cfg.caddyAdminUrl}`)
    },
  )
}

void main()
