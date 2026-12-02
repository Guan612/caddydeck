import { serve, type ServerType } from '@hono/node-server'
import type { Hono } from 'hono'

/**
 * Start the HTTP listener with dual-stack support: prefer binding '::' which
 * accepts both IPv4 and IPv6 connections on Linux (bindv6only=0). Falls back
 * to the configured IPv4 host when IPv6 is unavailable on the machine.
 */
export async function serveDualStack(
  app: Hono,
  options: { host: string; port: number },
  onListening?: (info: { address: string; port: number }) => void,
): Promise<ServerType> {
  const { host, port } = options
  const wantsDualStack = host === '0.0.0.0'

  if (wantsDualStack) {
    try {
      return await listenOnce(app, '::', port, onListening)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EADDRNOTAVAIL' && code !== 'EAFNOSUPPORT') {
        throw err
      }
      // IPv6 not available on this machine — fall back to IPv4-only
    }
  }

  return listenOnce(app, host, port, onListening)
}

function listenOnce(
  app: Hono,
  hostname: string,
  port: number,
  onListening?: (info: { address: string; port: number }) => void,
): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    let settled = false
    const server = serve(
      {
        // biome-ignore lint/suspicious/noExplicitAny: hono node-server FetchCallback signature differs across versions
        fetch: app.fetch as any,
        hostname,
        port,
      },
      (info) => {
        settled = true
        onListening?.(info)
        resolve(server)
      },
    )

    server.once('error', (err: NodeJS.ErrnoException) => {
      if (!settled) {
        reject(err)
      }
    })
  })
}
