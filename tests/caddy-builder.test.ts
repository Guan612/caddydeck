import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-builder-'))

process.env.DATA_DIR = tmpDir
process.env.DISABLE_SCHEDULERS = 'true'

const { resetConfigForTests } = await import('@/server/config')
resetConfigForTests({
  dataDir: tmpDir,
  dbPath: path.join(tmpDir, 'test.sqlite'),
  certsDir: path.join(tmpDir, 'certs'),
  acmeDir: path.join(tmpDir, 'acme'),
  secretKeyPath: path.join(tmpDir, '.secret.key'),
})

const { closeDb, getDb, getDefaultGlobalSettings, nowIso, newId } = await import('@/server/db')
const { buildCaddyConfig } = await import('@/server/services/caddy.builder')

// Initialize schema
getDb()

const baseSettings = getDefaultGlobalSettings()

function makeProxyHost(overrides: Record<string, unknown> = {}) {
  return {
    id: newId('pxy'),
    name: 'test-site',
    domains: ['app.example.com'],
    listenPort: null,
    httpPort: null,
    upstreams: ['http://127.0.0.1:8080'],
    enableHttps: true,
    forceHttps: true,
    certificateId: null,
    websocketEnabled: true,
    sseEnabled: false,
    upstreamTlsSkipVerify: false,
    customHeaders: [],
    basicAuthEnabled: false,
    basicAuthUsers: [],
    ipAclMode: 'none' as const,
    ipAclRules: [],
    enabled: true,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    ...overrides,
  }
}

function makeCert(overrides: Record<string, unknown> = {}) {
  return {
    id: newId('cert'),
    name: 'wildcard-cert',
    domains: ['example.com', '*.example.com'],
    challengeType: 'dns-01' as const,
    providerId: null,
    caProvider: 'letsencrypt' as const,
    autoRenew: true,
    renewBeforeDays: 30,
    status: 'active' as const,
    issuer: "Let's Encrypt",
    notBefore: new Date(Date.now() - 86400000).toISOString(),
    notAfter: new Date(Date.now() + 60 * 86400000).toISOString(),
    lastError: null,
    lastRenewedAt: null,
    certPath: path.join(tmpDir, 'certs', 'wild', 'fullchain.pem'),
    keyPath: path.join(tmpDir, 'certs', 'wild', 'privkey.pem'),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    ...overrides,
  }
}

describe('Caddy config builder', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('emits an empty but valid config when no proxies exist', () => {
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [],
      certificates: [],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })
    expect(res.activeRoutesCount).toBe(0)
    const apps = res.config.apps as Record<string, any>
    const servers = apps.http.servers as Record<string, Record<string, unknown>>
    // Only the default HTTP server with ACME challenge passthrough
    expect(Object.keys(servers)).toContain('http_80')
  })

  it('builds HTTPS server on default port 443 with wildcard cert SNI policy and auto-matching', () => {
    const cert = makeCert()
    const host = makeProxyHost({ domains: ['app.example.com'] })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [cert],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })

    expect(res.activeRoutesCount).toBe(1)
    expect(res.loadedCertsCount).toBe(1)

    const apps = res.config.apps as Record<string, any>
    expect(apps.tls.certificates.load_files[0].tags).toContain(`cert_${cert.id}`)

    const httpsServer = apps.http.servers['https_443']
    expect(httpsServer).toBeDefined()
    expect(httpsServer.listen).toEqual([':443'])
    expect(httpsServer.automatic_https.disable).toBe(true)

    // Route should match host app.example.com
    const route = httpsServer.routes[0]
    expect(route.match[0].host).toEqual(['app.example.com'])

    // TLS connection policy pins the wildcard cert via SNI
    const policies = httpsServer.tls_connection_policies
    expect(policies.length).toBeGreaterThanOrEqual(2)
    expect(policies[0].match.sni).toEqual(['app.example.com'])
    expect(policies[0].certificate_selection.any_tag).toContain(`cert_${cert.id}`)
  })

  it('uses custom non-443 listen port with 308 redirect including port suffix', () => {
    const cert = makeCert()
    const host = makeProxyHost({ listenPort: 8443, httpPort: 8080 })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [cert],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })

    const apps = res.config.apps as Record<string, any>
    const httpsServer = apps.http.servers['https_8443']
    expect(httpsServer).toBeDefined()
    // Custom HTTPS port must still terminate TLS
    expect(httpsServer.tls_connection_policies.length).toBeGreaterThanOrEqual(1)

    // HTTP :8080 should hold the 308 redirect with :8443 suffix
    const httpServer = apps.http.servers['http_8080']
    expect(httpServer).toBeDefined()
    const redirectRoute = httpServer.routes.find(
      (r: any) => r.match?.[0]?.host?.includes('app.example.com'),
    )
    expect(redirectRoute).toBeDefined()
    expect(redirectRoute.handle[0].status_code).toBe(308)
    expect(redirectRoute.handle[0].headers.Location[0]).toContain(':8443')
  })

  it('compiles Basic Auth into Caddy native http_basic provider with bcrypt hashes', () => {
    const host = makeProxyHost({
      basicAuthEnabled: true,
      basicAuthUsers: [{ username: 'alice', passwordHash: '$2b$10$abcdefghijklmnopqrstuv' }],
    })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })

    const apps = res.config.apps as Record<string, any>
    const server = apps.http.servers['https_443']
    const subroute = server.routes[0].handle[0]
    const authHandler = subroute.routes.find((r: any) =>
      r.handle?.some?.((h: any) => h.handler === 'authentication'),
    )
    expect(authHandler).toBeDefined()
    const provider = authHandler.handle.find((h: any) => h.handler === 'authentication')
    expect(provider.providers.http_basic.accounts[0].username).toBe('alice')
    expect(provider.providers.http_basic.accounts[0].password).toMatch(/^\$2/)
  })

  it('compiles IP allowlist into remote_ip matcher with 403 fallback route', () => {
    const host = makeProxyHost({
      ipAclMode: 'allow',
      ipAclRules: ['192.168.1.0/24', '240e:800::/20'],
    })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })

    const apps = res.config.apps as Record<string, any>
    const subroute = apps.http.servers['https_443'].routes[0].handle[0]
    const blockedRoute = subroute.routes.find(
      (r: any) => r.match?.[0]?.not?.[0]?.remote_ip !== undefined,
    )
    expect(blockedRoute).toBeDefined()
    expect(blockedRoute.match[0].not[0].remote_ip.ranges).toEqual([
      '192.168.1.0/24',
      '240e:800::/20',
    ])
    expect(blockedRoute.handle[0].status_code).toBe(403)
  })

  it('compiles IP denylist into direct remote_ip matcher', () => {
    const host = makeProxyHost({
      ipAclMode: 'deny',
      ipAclRules: ['203.0.113.5'],
    })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })

    const apps = res.config.apps as Record<string, any>
    const subroute = apps.http.servers['https_443'].routes[0].handle[0]
    const denyRoute = subroute.routes.find((r: any) => r.match?.[0]?.remote_ip !== undefined)
    expect(denyRoute).toBeDefined()
    expect(denyRoute.match[0].remote_ip.ranges).toEqual(['203.0.113.5'])
  })

  it('rewrites certificate file paths from local dir to Caddy-mounted dir', () => {
    const cert = makeCert({
      certPath: path.join(tmpDir, 'certs', 'cert_abc', 'fullchain.pem'),
      keyPath: path.join(tmpDir, 'certs', 'cert_abc', 'privkey.pem'),
    })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [],
      certificates: [cert],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: '/data/certs',
    })

    const apps = res.config.apps as Record<string, any>
    const loadFile = apps.tls.certificates.load_files[0]
    expect(loadFile.certificate.replace(/\\/g, '/')).toContain('cert_abc/fullchain.pem')
    expect(loadFile.key.replace(/\\/g, '/')).toContain('cert_abc/privkey.pem')
  })

  it('adds flush_interval -1 for SSE-enabled hosts and https transport for tls upstreams', () => {
    const host = makeProxyHost({
      sseEnabled: true,
      upstreams: ['https://internal.example.com:9443'],
      upstreamTlsSkipVerify: true,
    })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })

    const apps = res.config.apps as Record<string, any>
    const subroute = apps.http.servers['https_443'].routes[0].handle[0]
    const proxyRoute = subroute.routes.find((r: any) =>
      r.handle?.some?.((h: any) => h.handler === 'reverse_proxy'),
    )
    const proxyHandler = proxyRoute.handle.find((h: any) => h.handler === 'reverse_proxy')
    expect(proxyHandler.flush_interval).toBe(-1)
    expect(proxyHandler.transport.tls.insecure_skip_verify).toBe(true)
    expect(proxyHandler.upstreams[0].dial).toBe('internal.example.com:9443')
  })

  it('warns when HTTPS host has no matching certificate', () => {
    const host = makeProxyHost({ domains: ['uncovered.example.org'] })
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [host],
      certificates: [makeCert()],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })
    expect(res.warnings.length).toBeGreaterThan(0)
    expect(res.warnings[0]).toContain('尚未匹配到有效证书')
  })

  it('skips disabled hosts', () => {
    const res = buildCaddyConfig({
      settings: baseSettings,
      proxyHosts: [makeProxyHost({ enabled: false })],
      certificates: [],
      acmeChallengeUpstream: '127.0.0.1:9659',
      localCertsDir: tmpDir,
      caddyCertsDir: tmpDir,
    })
    expect(res.activeRoutesCount).toBe(0)
  })
})

afterAll(() => {
  closeDb()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})
