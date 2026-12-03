import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-e2e-'))
const FAKE_CADDY_PORT = 20199

process.env.DATA_DIR = tmpDir
process.env.PORT = '9759'
process.env.CADDY_ADMIN_URL = `http://127.0.0.1:${FAKE_CADDY_PORT}`
process.env.DISABLE_SCHEDULERS = 'true'

const { resetConfigForTests } = await import('@/server/config')
resetConfigForTests({
  port: 9759,
  dataDir: tmpDir,
  dbPath: path.join(tmpDir, 'test.sqlite'),
  certsDir: path.join(tmpDir, 'certs'),
  caddyCertsDir: path.join(tmpDir, 'certs'),
  acmeDir: path.join(tmpDir, 'acme'),
  secretKeyPath: path.join(tmpDir, '.secret.key'),
  caddyAdminUrl: `http://127.0.0.1:${FAKE_CADDY_PORT}`,
})

const { resetAuthForTests } = await import('@/server/auth/auth')
const { closeDb, getDb, dnsProviders } = await import('@/server/db')
resetAuthForTests()

function generateSelfSignedCert(commonName: string, sanDns: string[]): {
  certPem: string
  keyPem: string
} {
  const dir = fs.mkdtempSync(path.join(tmpDir, 'ssl-'))
  const keyFile = path.join(dir, 'key.pem')
  const certFile = path.join(dir, 'cert.pem')
  const sanValue = sanDns.map((d) => `DNS:${d}`).join(',')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyFile,
    '-out',
    certFile,
    '-days',
    '90',
    '-nodes',
    '-subj',
    `/CN=${commonName}`,
    '-addext',
    `subjectAltName=${sanValue}`,
  ])
  return {
    certPem: fs.readFileSync(certFile, 'utf8'),
    keyPem: fs.readFileSync(keyFile, 'utf8'),
  }
}

// In-memory fake Caddy Admin API capturing /load payloads
let lastCaddyConfig: Record<string, unknown> | null = null
const caddyServer = http.createServer((req, res) => {
  if (req.url === '/load' && req.method === 'POST') {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      try {
        lastCaddyConfig = JSON.parse(body)
        res.writeHead(200).end('OK')
      } catch (err) {
        res.writeHead(400).end(String(err))
      }
    })
    return
  }
  if (req.url === '/config/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
    return
  }
  res.writeHead(404).end()
})

beforeAll(async () => {
  await new Promise<void>((resolve) => caddyServer.listen(FAKE_CADDY_PORT, '127.0.0.1', resolve))
})

afterAll(async () => {
  resetAuthForTests()
  closeDb()
  await new Promise<void>((resolve) => caddyServer.close(() => resolve()))
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

const { createHonoApp } = await import('@/server/app')
const app = createHonoApp()

async function req(
  method: string,
  url: string,
  body?: unknown,
  cookie?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    Origin: 'http://127.0.0.1:9759',
    Host: '127.0.0.1:9759',
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (cookie) headers['Cookie'] = cookie
  return app.request(`http://127.0.0.1:9759${url}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

function extractCookies(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? []
  return raw
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ')
}

describe('API end-to-end flow (Better Auth + Drizzle + Hono + Caddy)', () => {
  let adminCookie = ''

  it('reports uninitialized state', async () => {
    const res = await req('GET', '/api/auth/me')
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.initialized).toBe(false)
    expect(data.authenticated).toBe(false)
  })

  it('rejects unauthenticated access to protected APIs', async () => {
    const res = await req('GET', '/api/ddns')
    expect(res.status).toBe(401)
  })

  it('initializes admin account via Better Auth and sets session cookie', async () => {
    const res = await req('POST', '/api/auth/setup', {
      username: 'admin',
      password: 'supersecret1',
      acmeEmail: 'admin@example.com',
    })
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.initialized).toBe(true)
    expect(data.authenticated).toBe(true)
    expect(data.user.username).toBe('admin')
    adminCookie = extractCookies(res)
    expect(adminCookie).toContain('better-auth.session_token=')
  })

  it('locks out duplicate setup and public Better Auth sign-up endpoints', async () => {
    const dupSetup = await req('POST', '/api/auth/setup', {
      username: 'evil',
      password: 'password123',
    })
    expect(dupSetup.status).toBe(409)

    const publicSignUp = await req('POST', '/api/auth/sign-up/email', {
      name: 'stranger',
      email: 'stranger@example.com',
      password: 'password123',
    })
    expect(publicSignUp.status).toBe(403)
  })

  it('rejects wrong password login via Better Auth username plugin', async () => {
    const res = await req('POST', '/api/auth/sign-in/username', {
      username: 'admin',
      password: 'wrong-password',
    })
    expect(res.status).toBe(401)
  })

  it('logs in with Better Auth username/password and validates /api/auth/me', async () => {
    const res = await req('POST', '/api/auth/sign-in/username', {
      username: 'admin',
      password: 'supersecret1',
    })
    expect(res.status).toBe(200)
    adminCookie = extractCookies(res)
    expect(adminCookie).toContain('better-auth.session_token=')

    const meRes = await req('GET', '/api/auth/me', undefined, adminCookie)
    const me = await meRes.json()
    expect(me.authenticated).toBe(true)
    expect(me.user.username).toBe('admin')
  })

  it('health endpoint works without auth', async () => {
    const res = await req('GET', '/api/health')
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.service).toBe('ddns-proxy-dashboard')
  })

  it('creates a Cloudflare provider with AES-256-GCM encrypted credentials', async () => {
    const res = await req(
      'POST',
      '/api/providers',
      {
        name: 'CF 主账号',
        type: 'cloudflare',
        credentials: { apiToken: 'cf-e2e-token-1234567890' },
      },
      adminCookie,
    )
    expect(res.status).toBe(201)
    const { item } = await res.json()
    expect(item.name).toBe('CF 主账号')
    expect(item.maskedCredentials.apiToken).toContain('••••')

    const rows = await getDb().select().from(dnsProviders)
    expect(rows.length).toBe(1)
    expect(rows[0].credentialsEncrypted).not.toContain('cf-e2e-token')
    expect(rows[0].credentialsEncrypted.startsWith('v1:')).toBe(true)
  })

  it('creates a DDNS rule and executes sync with mocked IP + provider HTTP', async () => {
    const providersRes = await req('GET', '/api/providers', undefined, adminCookie)
    const { items: providers } = await providersRes.json()

    const createRes = await req(
      'POST',
      '/api/ddns',
      {
        name: '家庭 IPv4',
        providerId: providers[0].id,
        domain: 'example.com',
        subdomain: 'home',
        recordType: 'A',
        ipSource: 'public_api',
        intervalSec: 300,
      },
      adminCookie,
    )
    expect(createRes.status).toBe(201)
    const { item: rule } = await createRes.json()
    expect(rule.fqdn).toBe('home.example.com')

    const { syncDdnsRule } = await import('@/server/services/ddns.service')
    const mockFetch = async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.includes('/zones?name=')) {
        return new Response(
          JSON.stringify({ success: true, result: [{ id: 'z1', name: 'example.com' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (s.includes('/dns_records?')) {
        return new Response(JSON.stringify({ success: true, result: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ success: true, result: { id: 'r1' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }

    const res1 = await syncDdnsRule(rule.id, {
      ipResolver: async () => '203.0.113.77',
      fetchImpl: mockFetch as typeof globalThis.fetch,
    })
    expect(res1.status).toBe('updated')
    expect(res1.newIp).toBe('203.0.113.77')

    // Second run with same IP skips remote DNS update
    const res2 = await syncDdnsRule(rule.id, {
      ipResolver: async () => '203.0.113.77',
      fetchImpl: mockFetch as typeof globalThis.fetch,
    })
    expect(res2.status).toBe('unchanged')

    // Create a second temporary DDNS rule and verify deleting it also removes the remote DNS record
    const createRes2 = await req(
      'POST',
      '/api/ddns',
      {
        name: '临时子域名',
        providerId: providers[0].id,
        domain: 'example.com',
        subdomain: 'temp',
        recordType: 'A',
        ipSource: 'public_api',
        intervalSec: 300,
      },
      adminCookie,
    )
    expect(createRes2.status).toBe(201)
    const { item: tempRule } = await createRes2.json()

    const { deleteDdnsRuleWithRemote } = await import('@/server/services/ddns.service')
    const deleteCalls: string[] = []
    const deleteFetch = async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      deleteCalls.push(`${init?.method ?? 'GET'} ${s}`)
      if (s.includes('/zones?name=')) {
        return new Response(
          JSON.stringify({ success: true, result: [{ id: 'z1', name: 'example.com' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (s.includes('/dns_records?')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 'rec-temp-1', type: 'A', name: 'temp.example.com', content: '203.0.113.77', ttl: 300 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ success: true, result: { id: 'rec-temp-1' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }

    const delResult = await deleteDdnsRuleWithRemote(tempRule.id, {
      deleteRemote: true,
      fetchImpl: deleteFetch as typeof globalThis.fetch,
    })
    expect(delResult).not.toBeNull()
    expect(delResult!.remoteDeleted).toBe(true)
    expect(delResult!.deletedCount).toBe(1)
    expect(deleteCalls.some((c) => c.startsWith('DELETE ') && c.endsWith('/dns_records/rec-temp-1'))).toBe(true)
  })

  it('uploads a self-signed X.509 certificate pair and hot-reloads Caddy /load', async () => {
    const { certPem, keyPem } = generateSelfSignedCert('test.example.com', [
      'test.example.com',
      '*.test.example.com',
    ])

    const res = await req(
      'POST',
      '/api/certificates/upload',
      { name: '自签测试证书', certPem, keyPem },
      adminCookie,
    )
    expect(res.status).toBe(201)
    const { item } = await res.json()
    expect(item.domains).toContain('test.example.com')
    expect(item.domains).toContain('*.test.example.com')
    expect(item.status).toBe('active')
    expect(fs.existsSync(item.certPath)).toBe(true)
    expect(fs.existsSync(item.keyPath)).toBe(true)

    const proxyRes = await req(
      'POST',
      '/api/proxies',
      {
        name: '测试站点',
        domains: ['app.test.example.com'],
        listenPort: 8443,
        upstreams: ['http://127.0.0.1:9000'],
        enableHttps: true,
        forceHttps: true,
        certificateId: item.id,
        basicAuthEnabled: true,
        basicAuthUsers: [{ username: 'bob', password: 'bob-password-1' }],
        ipAclMode: 'allow',
        ipAclRules: ['192.168.1.0/24'],
      },
      adminCookie,
    )
    expect(proxyRes.status).toBe(201)
    const proxyData = await proxyRes.json()
    expect(proxyData.caddySync.ok).toBe(true)
    expect(proxyData.item.resolvedCertificateId).toBe(item.id)
    expect(proxyData.item.basicAuthUsernames).toEqual(['bob'])

    expect(lastCaddyConfig).not.toBeNull()
    const apps = lastCaddyConfig!.apps as Record<string, any>
    expect(apps.tls.certificates.load_files.length).toBe(1)
    const httpsServer = apps.http.servers['https_8443']
    expect(httpsServer).toBeDefined()
    expect(httpsServer.routes[0].match[0].host).toEqual(['app.test.example.com'])

    const subroute = httpsServer.routes[0].handle[0]
    const handlers = subroute.routes.flatMap((r: any) => r.handle ?? [])
    expect(handlers.some((h: any) => h.handler === 'authentication')).toBe(true)
    const blockRoute = subroute.routes.find((r: any) => r.match?.[0]?.not)
    expect(blockRoute.handle[0].status_code).toBe(403)
  })

  it('rejects mismatched cert/key pair on upload', async () => {
    const pairA = generateSelfSignedCert('a.example.com', ['a.example.com'])
    const pairB = generateSelfSignedCert('b.example.com', ['b.example.com'])

    const res = await req(
      'POST',
      '/api/certificates/upload',
      { name: '不匹配证书', certPem: pairA.certPem, keyPem: pairB.keyPem },
      adminCookie,
    )
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toContain('不匹配')
  })

  it('previews Caddy config and deletes proxy with sync', async () => {
    const previewRes = await req('GET', '/api/proxies/caddy/preview', undefined, adminCookie)
    expect(previewRes.status).toBe(200)
    const preview = await previewRes.json()
    expect(preview.activeRoutesCount).toBeGreaterThanOrEqual(1)

    const proxiesRes = await req('GET', '/api/proxies', undefined, adminCookie)
    const { items } = await proxiesRes.json()
    const delRes = await req('DELETE', `/api/proxies/${items[0].id}`, undefined, adminCookie)
    expect(delRes.status).toBe(200)
    const delData = await delRes.json()
    expect(delData.caddySync.ok).toBe(true)
  })

  it('updates global settings and reflects in GET', async () => {
    const res = await req(
      'PUT',
      '/api/settings',
      { defaultHttpsPort: 8443, acmeEmail: 'noc@example.com' },
      adminCookie,
    )
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.settings.defaultHttpsPort).toBe(8443)
    expect(data.settings.acmeEmail).toBe('noc@example.com')
  })

  it('changes password via Better Auth and logs in with new password', async () => {
    const changeRes = await req(
      'POST',
      '/api/auth/change-password',
      { currentPassword: 'supersecret1', newPassword: 'newpassword99' },
      adminCookie,
    )
    expect(changeRes.status).toBe(200)

    const loginRes = await req('POST', '/api/auth/sign-in/username', {
      username: 'admin',
      password: 'newpassword99',
    })
    expect(loginRes.status).toBe(200)
    adminCookie = extractCookies(loginRes)
  })

  it('stores audit logs for all mutations', async () => {
    const res = await req('GET', '/api/dashboard/audit-logs', undefined, adminCookie)
    const { items } = await res.json()
    const actions = items.map((i: { action: string }) => i.action)
    expect(actions).toContain('auth.setup')
    expect(actions).toContain('auth.change_password')
    expect(actions).toContain('provider.create')
    expect(actions).toContain('ddns.create')
    expect(actions).toContain('cert.upload')
    expect(actions).toContain('proxy.create')
    expect(actions).toContain('proxy.delete')
    expect(actions).toContain('settings.update')
  })

  it('serves ACME HTTP-01 challenge responses', async () => {
    const notFound = await req('GET', '/.well-known/acme-challenge/unknown-token')
    expect(notFound.status).toBe(404)

    const { setHttp01ChallengeForTests } = await import('@/server/services/acme.service')
    setHttp01ChallengeForTests('known-token', 'known-token.payload.signature')
    const ok = await req('GET', '/.well-known/acme-challenge/known-token')
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('known-token.payload.signature')
  })

  it('overview aggregates stats and detects live Caddy connection', async () => {
    const res = await req('GET', '/api/dashboard/overview', undefined, adminCookie)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.caddy.connected).toBe(true)
    expect(data.stats.providersTotal).toBe(1)
  })

  it('manages root domains, auto-backfills from DDNS, and aggregates linked resources', async () => {
    // example.com should already be auto-backfilled from the DDNS rule created earlier
    const listRes1 = await req('GET', '/api/domains', undefined, adminCookie)
    expect(listRes1.status).toBe(200)
    const { items: domains1 } = await listRes1.json()
    const exampleDomain = domains1.find((d: { domain: string }) => d.domain === 'example.com')
    expect(exampleDomain).toBeDefined()
    expect(exampleDomain.ddnsRules.length).toBe(1)
    expect(exampleDomain.ddnsRules[0].fqdn).toBe('home.example.com')

    // Manually add test.example.com root domain and verify uploaded cert links under it
    const providersRes = await req('GET', '/api/providers', undefined, adminCookie)
    const { items: providers } = await providersRes.json()
    const addRes = await req(
      'POST',
      '/api/domains',
      { domain: 'test.example.com', providerId: providers[0].id, remark: '测试根域名' },
      adminCookie,
    )
    expect(addRes.status).toBe(201)

    // Duplicate domain rejected with 409
    const dupRes = await req(
      'POST',
      '/api/domains',
      { domain: 'test.example.com', providerId: providers[0].id },
      adminCookie,
    )
    expect(dupRes.status).toBe(409)

    const listRes2 = await req('GET', '/api/domains', undefined, adminCookie)
    const { items: domains2 } = await listRes2.json()
    const testDom = domains2.find((d: { domain: string }) => d.domain === 'test.example.com')
    expect(testDom).toBeDefined()
    expect(testDom.certificates.length).toBeGreaterThanOrEqual(1)
  })
})
