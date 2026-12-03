import path from 'node:path'
import { domainMatchesPattern } from '@/lib/format'
import type { GlobalSettings } from '@/lib/schemas'
import type { CertificateRecord, ProxyHostRecord } from '@/server/db'
import { validateCaddyAdminUrl } from '@/server/security'

export interface CaddyBuilderInput {
  settings: GlobalSettings
  proxyHosts: ProxyHostRecord[]
  certificates: CertificateRecord[]
  acmeChallengeUpstream: string
  localCertsDir: string
  caddyCertsDir: string
}

export interface CaddyConfigBuildResult {
  config: Record<string, unknown>
  activeRoutesCount: number
  loadedCertsCount: number
  warnings: string[]
}

function toPosixCertPath(storedPath: string, localCertsDir: string, caddyCertsDir: string): string {
  const normalizedLocal = path.resolve(localCertsDir)
  const normalizedStored = path.resolve(storedPath)
  if (normalizedStored.startsWith(normalizedLocal)) {
    const rel = path.relative(normalizedLocal, normalizedStored).split(path.sep).join('/')
    const base = caddyCertsDir.replace(/\\/g, '/').replace(/\/+$/, '')
    return `${base}/${rel}`
  }
  return storedPath.replace(/\\/g, '/')
}

function extractAdminListen(caddyAdminUrl: string): string {
  try {
    const validated = validateCaddyAdminUrl(caddyAdminUrl)
    const u = new URL(validated)
    return `${u.hostname}:${u.port || '2019'}`
  } catch {
    return '127.0.0.1:2019'
  }
}

function parseUpstream(raw: string): { dial: string; isHttps: boolean } {
  const trimmed = raw.trim()
  const hasProto = /^https?:\/\//i.test(trimmed)
  const url = new URL(hasProto ? trimmed : `http://${trimmed}`)
  const isHttps = url.protocol === 'https:'
  const port = url.port || (isHttps ? '443' : '80')
  const host = url.hostname.includes(':') ? `[${url.hostname}]` : url.hostname
  return { dial: `${host}:${port}`, isHttps }
}

export function resolveCertificateForProxyHost(
  host: ProxyHostRecord,
  certificates: CertificateRecord[],
): CertificateRecord | null {
  const usableCerts = certificates.filter(
    (c) => (c.status === 'active' || c.status === 'expiring') && Boolean(c.certPath && c.keyPath),
  )

  if (host.certificateId) {
    const explicit = usableCerts.find((c) => c.id === host.certificateId)
    if (explicit) return explicit
  }

  // Auto-match: find certificate covering all proxy host domains, preferring exact matches over wildcards
  let bestCert: CertificateRecord | null = null
  let bestScore = -1

  for (const cert of usableCerts) {
    const allCovered = host.domains.every((domain) =>
      cert.domains.some((pattern) => domainMatchesPattern(domain, pattern)),
    )
    if (!allCovered) continue

    const exactCount = host.domains.filter((domain) =>
      cert.domains.some((p) => p.toLowerCase() === domain.toLowerCase()),
    ).length
    const expiryTs = cert.notAfter ? new Date(cert.notAfter).getTime() : 0
    const score = exactCount * 1_000_000_000 + Math.floor(expiryTs / 1000)

    if (score > bestScore) {
      bestScore = score
      bestCert = cert
    }
  }

  return bestCert
}

function buildProxyTerminalHandlers(host: ProxyHostRecord): Record<string, unknown>[] {
  const parsedUpstreams = host.upstreams.map(parseUpstream)
  const usesHttpsUpstream = parsedUpstreams.some((u) => u.isHttps)

  const requestSetHeaders: Record<string, string[]> = {
    'X-Real-IP': ['{http.request.remote.host}'],
    'X-Forwarded-Proto': ['{http.request.scheme}'],
  }
  const responseSetHeaders: Record<string, string[]> = {}

  for (const h of host.customHeaders ?? []) {
    if (h.direction === 'response') {
      responseSetHeaders[h.name] = [h.value]
    } else {
      requestSetHeaders[h.name] = [h.value]
    }
  }

  const reverseProxyHandler: Record<string, unknown> = {
    handler: 'reverse_proxy',
    upstreams: parsedUpstreams.map((u) => ({ dial: u.dial })),
    headers: {
      request: { set: requestSetHeaders },
      ...(Object.keys(responseSetHeaders).length > 0
        ? { response: { set: responseSetHeaders } }
        : {}),
    },
  }

  if (host.sseEnabled) {
    reverseProxyHandler.flush_interval = -1
  }

  if (usesHttpsUpstream) {
    reverseProxyHandler.transport = {
      protocol: 'http',
      tls: host.upstreamTlsSkipVerify ? { insecure_skip_verify: true } : {},
    }
  }

  const handlers: Record<string, unknown>[] = []

  // Basic Auth (Caddy native http_basic expects bcrypt password hashes)
  if (host.basicAuthEnabled && host.basicAuthUsers.length > 0) {
    handlers.push({
      handler: 'authentication',
      providers: {
        http_basic: {
          accounts: host.basicAuthUsers.map((u) => ({
            username: u.username,
            password: u.passwordHash,
          })),
        },
      },
    })
  }

  handlers.push(reverseProxyHandler)
  return handlers
}

function buildHostRoute(host: ProxyHostRecord): Record<string, unknown> {
  const innerRoutes: Record<string, unknown>[] = []

  // IP Access Control (allowlist / denylist)
  if (host.ipAclMode === 'allow' && host.ipAclRules.length > 0) {
    innerRoutes.push({
      match: [{ not: [{ remote_ip: { ranges: host.ipAclRules } }] }],
      handle: [
        {
          handler: 'static_response',
          status_code: 403,
          body: 'Forbidden: IP address not allowed',
        },
      ],
      terminal: true,
    })
  } else if (host.ipAclMode === 'deny' && host.ipAclRules.length > 0) {
    innerRoutes.push({
      match: [{ remote_ip: { ranges: host.ipAclRules } }],
      handle: [
        {
          handler: 'static_response',
          status_code: 403,
          body: 'Forbidden: IP address blocked',
        },
      ],
      terminal: true,
    })
  }

  innerRoutes.push({
    handle: buildProxyTerminalHandlers(host),
  })

  return {
    match: [{ host: host.domains }],
    handle: [
      {
        handler: 'subroute',
        routes: innerRoutes,
      },
    ],
    terminal: true,
  }
}

export function buildCaddyConfig(input: CaddyBuilderInput): CaddyConfigBuildResult {
  const { settings, proxyHosts, certificates, acmeChallengeUpstream, localCertsDir, caddyCertsDir } =
    input
  const warnings: string[] = []
  const enabledHosts = proxyHosts.filter((h) => h.enabled)

  // Collect all valid certificates on disk for Caddy load_files
  const loadFiles: Array<{ certificate: string; key: string; tags: string[] }> = []
  const activeCertIds = new Set<string>()
  for (const cert of certificates) {
    if ((cert.status === 'active' || cert.status === 'expiring') && cert.certPath && cert.keyPath) {
      loadFiles.push({
        certificate: toPosixCertPath(cert.certPath, localCertsDir, caddyCertsDir),
        key: toPosixCertPath(cert.keyPath, localCertsDir, caddyCertsDir),
        tags: [`cert_${cert.id}`],
      })
      activeCertIds.add(cert.id)
    }
  }

  // Group routes by listening port and protocol
  const httpsServers = new Map<
    number,
    {
      routes: Record<string, unknown>[]
      tlsPolicies: Record<string, unknown>[]
    }
  >()
  const httpServers = new Map<number, Record<string, unknown>[]>()

  const ensureHttpServer = (port: number) => {
    if (!httpServers.has(port)) httpServers.set(port, [])
    return httpServers.get(port)!
  }

  const ensureHttpsServer = (port: number) => {
    if (!httpsServers.has(port)) httpsServers.set(port, { routes: [], tlsPolicies: [] })
    return httpsServers.get(port)!
  }

  // Always wire HTTP-01 ACME challenge passthrough on defaultHttpPort when HTTP listener is enabled
  if (settings.enableHttpListener) {
    const defaultHttpRoutes = ensureHttpServer(settings.defaultHttpPort)
    defaultHttpRoutes.push({
      match: [{ path: ['/.well-known/acme-challenge/*'] }],
      handle: [
        {
          handler: 'reverse_proxy',
          upstreams: [{ dial: acmeChallengeUpstream }],
        },
      ],
      terminal: true,
    })
  }

  let activeRoutesCount = 0

  for (const host of enabledHosts) {
    const effectiveHttpsPort = host.listenPort ?? settings.defaultHttpsPort
    const effectiveHttpPort = host.httpPort ?? settings.defaultHttpPort

    if (host.enableHttps) {
      const matchedCert = resolveCertificateForProxyHost(host, certificates)
      if (!matchedCert) {
        warnings.push(
          `站点 "${host.name}" (${host.domains.join(', ')}) 已开启 HTTPS，但尚未匹配到有效证书`,
        )
      }

      const srv = ensureHttpsServer(effectiveHttpsPort)
      srv.routes.push(buildHostRoute(host))
      activeRoutesCount += 1

      if (matchedCert && activeCertIds.has(matchedCert.id)) {
        srv.tlsPolicies.push({
          match: { sni: host.domains },
          certificate_selection: { any_tag: [`cert_${matchedCert.id}`] },
        })
      }

      // Optional HTTP -> HTTPS 308 redirect (respecting custom non-443 HTTPS port)
      if (host.forceHttps && settings.enableHttpListener && effectiveHttpPort !== effectiveHttpsPort) {
        const httpRoutes = ensureHttpServer(effectiveHttpPort)
        const portSuffix = effectiveHttpsPort === 443 ? '' : `:${effectiveHttpsPort}`
        httpRoutes.push({
          match: [{ host: host.domains }],
          handle: [
            {
              handler: 'static_response',
              status_code: 308,
              headers: {
                Location: [`https://{http.request.host}${portSuffix}{http.request.uri}`],
              },
            },
          ],
          terminal: true,
        })
      }
    } else {
      const httpRoutes = ensureHttpServer(host.listenPort ?? effectiveHttpPort)
      httpRoutes.push(buildHostRoute(host))
      activeRoutesCount += 1
    }
  }

  const servers: Record<string, Record<string, unknown>> = {}

  for (const [port, routes] of httpServers.entries()) {
    // Avoid port conflict if an HTTPS server already claimed the exact same port
    if (httpsServers.has(port)) {
      warnings.push(`端口 ${port} 同时配置了 HTTP 与 HTTPS，已优先保留 HTTPS 监听`)
      continue
    }
    servers[`http_${port}`] = {
      listen: [`:${port}`],
      automatic_https: { disable: true },
      routes,
    }
  }

  for (const [port, srv] of httpsServers.entries()) {
    servers[`https_${port}`] = {
      listen: [`:${port}`],
      automatic_https: { disable: true },
      // Always include a fallback empty TLS policy so non-443 custom ports still terminate TLS
      tls_connection_policies: [...srv.tlsPolicies, {}],
      routes: srv.routes,
    }
  }

  const config: Record<string, unknown> = {
    admin: {
      listen: extractAdminListen(settings.caddyAdminUrl),
    },
    apps: {
      ...(loadFiles.length > 0
        ? {
            tls: {
              certificates: {
                load_files: loadFiles,
              },
            },
          }
        : {}),
      http: {
        servers,
      },
    },
  }

  return {
    config,
    activeRoutesCount,
    loadedCertsCount: loadFiles.length,
    warnings,
  }
}
