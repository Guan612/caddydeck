import fs from 'node:fs'
import path from 'node:path'
import sea from 'node:sea'
import { Hono } from 'hono'
import { createHonoApp } from './app'
import { ensureBackgroundServicesStarted } from './bootstrap'
import { isCliInvocation, runCliAndExit } from './cli'
import { getConfig } from './config'
import { serveDualStack } from './listener'
import { securityHeadersMiddleware } from './security'

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

function getMimeType(assetPath: string): string {
  const ext = path.extname(assetPath).toLowerCase()
  return MIME_TYPES[ext] || 'application/octet-stream'
}

export interface TanStackFetchHandler {
  fetch: (req: Request) => Promise<Response> | Response
}

export function startSeaServer(
  tanstackHandler: TanStackFetchHandler,
  fallbackClientDir?: string,
): void {
  if (isCliInvocation()) {
    void runCliAndExit()
    return
  }

  const cfg = getConfig()
  ensureBackgroundServicesStarted()

  const rootApp = new Hono()
  rootApp.use('*', securityHeadersMiddleware)
  const apiApp = createHonoApp()

  rootApp.all('/api/*', (c) => apiApp.fetch(c.req.raw))
  rootApp.all('/.well-known/acme-challenge/*', (c) => apiApp.fetch(c.req.raw))

  // Serve client static assets directly from embedded Node SEA assets (or disk fallback)
  const serveEmbeddedAsset = (pathname: string): Response | null => {
    if (sea.isSea()) {
      try {
        const raw = sea.getRawAsset(pathname)
        if (raw) {
          return new Response(new Uint8Array(raw), {
            status: 200,
            headers: {
              'Content-Type': getMimeType(pathname),
              'Cache-Control': pathname.startsWith('/assets/')
                ? 'public, max-age=31536000, immutable'
                : 'public, max-age=3600',
            },
          })
        }
      } catch {
        return null
      }
    } else if (fallbackClientDir) {
      const safeRel = pathname.replace(/^\/+/, '')
      const resolvedBase = path.resolve(fallbackClientDir)
      const fullPath = path.resolve(resolvedBase, safeRel)
      if (
        fullPath.startsWith(`${resolvedBase}${path.sep}`) &&
        fs.existsSync(fullPath) &&
        fs.statSync(fullPath).isFile()
      ) {
        const buf = fs.readFileSync(fullPath)
        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': getMimeType(pathname),
            'Cache-Control': pathname.startsWith('/assets/')
              ? 'public, max-age=31536000, immutable'
              : 'public, max-age=3600',
          },
        })
      }
    }
    return null
  }

  rootApp.get('/assets/*', (c) => {
    const resp = serveEmbeddedAsset(c.req.path)
    return resp ?? c.text('Asset not found', 404)
  })

  rootApp.get('/favicon.svg', (c) => {
    const resp = serveEmbeddedAsset('/favicon.svg')
    return resp ?? c.body(null, 204)
  })

  rootApp.get('/favicon.ico', (c) => {
    const resp = serveEmbeddedAsset('/favicon.ico') ?? serveEmbeddedAsset('/favicon.svg')
    return resp ?? c.body(null, 204)
  })

  // Delegate all SSR page routes to TanStack Start
  rootApp.all('*', (c) => tanstackHandler.fetch(c.req.raw))

  serveDualStack(
    rootApp,
    { host: cfg.host, port: cfg.port },
    (info) => {
      const displayHost = info.address === '::' || info.address === '0.0.0.0' ? '127.0.0.1' : info.address
      const dualStack = info.address === '::' ? ' (IPv4 + IPv6 双栈)' : ''
      console.log(
        `[DDNS Proxy Dashboard] 已启动 (${sea.isSea() ? '单文件二进制模式' : 'Node 捆绑模式'}${dualStack}): http://${displayHost}:${info.port}`,
      )
      console.log(`[DDNS Proxy Dashboard] 数据目录: ${cfg.dataDir}`)
      console.log(`[DDNS Proxy Dashboard] Caddy Admin API: ${cfg.caddyAdminUrl}`)
    },
  )
}
