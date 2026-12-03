import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import {
  BasicAuthUserInputSchema,
  CustomHeaderSchema,
  IpCidrSchema,
  UploadCertificateSchema,
} from '@/lib/schemas'
import { resetAuthForTests } from '@/server/auth/auth'
import { resetConfigForTests } from '@/server/config'
import { closeDb, getDb, getGlobalSettings, settings } from '@/server/db'
import {
  deriveSubKey,
  getAuthSecret,
  getMasterSecret,
  resetMasterSecretForTests,
} from '@/server/db/crypto'
import {
  resolveExpectedRequestOrigin,
  validateCaddyAdminUrl,
  validateGhProxyUrl,
} from '@/server/security'
import { verifyAndExtractSha256 } from '@/server/services/update.service'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-sec-'))

const baseTestConfig = resetConfigForTests({
  port: 9760,
  dataDir: tmpDir,
  dbPath: path.join(tmpDir, 'sec.sqlite'),
  certsDir: path.join(tmpDir, 'certs'),
  caddyCertsDir: path.join(tmpDir, 'certs'),
  acmeDir: path.join(tmpDir, 'acme'),
  secretKeyPath: path.join(tmpDir, '.secret.key'),
  caddyAdminUrl: 'http://127.0.0.1:20199',
  trustProxy: false,
  allowRemoteCaddyAdmin: false,
  setupToken: 'init-secret-token-123456',
})
resetAuthForTests()

const { createHonoApp } = await import('@/server/app')
const { resetAuthRateLimitForTests } = await import('@/server/routes/auth')
const app = createHonoApp()

afterAll(() => {
  resetAuthForTests()
  closeDb()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('Security: ghProxy & SHA256 fail-closed self-update validation', () => {
  it('accepts valid HTTPS mirror prefixes and rejects SSRF / URL injection payloads', () => {
    expect(validateGhProxyUrl('')).toBeNull()
    expect(validateGhProxyUrl('https://gh-proxy.com/')).toBe('https://gh-proxy.com')
    expect(validateGhProxyUrl('https://mirror.example.org/gh/')).toBe('https://mirror.example.org/gh')

    expect(() => validateGhProxyUrl('http://gh-proxy.com')).toThrow(/HTTPS/)
    expect(() => validateGhProxyUrl('https://evil.com/payload#')).toThrow(/\? 或 #/)
    expect(() => validateGhProxyUrl('https://evil.com/payload?x=1')).toThrow(/\? 或 #/)
    expect(() => validateGhProxyUrl('https://user:pass@evil.com')).toThrow(/用户名或密码/)
    expect(() => validateGhProxyUrl('https://127.0.0.1')).toThrow(/内网/)
    expect(() => validateGhProxyUrl('https://169.254.169.254')).toThrow(/内网/)
    expect(() => validateGhProxyUrl('https://10.0.0.1')).toThrow(/内网/)
    expect(() => validateGhProxyUrl('https://localhost')).toThrow(/内网/)
  })

  it('enforces fail-closed SHA256 verification against official SHA256SUMS.txt', async () => {
    const buf = Buffer.from('fake-elf-binary-payload')
    const validSha = crypto.createHash('sha256').update(buf).digest('hex')
    const sums = `${validSha}  ddns-proxy-dashboard-linux-x64\n`

    await expect(
      verifyAndExtractSha256(sums, 'ddns-proxy-dashboard-linux-x64', buf),
    ).resolves.toBeUndefined()

    await expect(
      verifyAndExtractSha256(sums, 'ddns-proxy-dashboard-linux-arm64', buf),
    ).rejects.toThrow(/未找到目标文件/)

    await expect(
      verifyAndExtractSha256(
        `${'0'.repeat(64)}  ddns-proxy-dashboard-linux-x64\n`,
        'ddns-proxy-dashboard-linux-x64',
        buf,
      ),
    ).rejects.toThrow(/SHA256 校验不匹配/)

    await expect(
      verifyAndExtractSha256('not-a-valid-hash  ddns-proxy-dashboard-linux-x64', 'ddns-proxy-dashboard-linux-x64', buf),
    ).rejects.toThrow(/格式无效/)
  })
})

describe('Security: Caddy Admin URL SSRF & public exposure prevention', () => {
  it('allows loopback by default and rejects wildcard/remote/non-HTTP URLs', () => {
    expect(validateCaddyAdminUrl('http://127.0.0.1:2019')).toBe('http://127.0.0.1:2019')
    expect(validateCaddyAdminUrl('http://localhost:2019/')).toBe('http://localhost:2019')
    expect(validateCaddyAdminUrl('http://[::1]:2019')).toBe('http://[::1]:2019')

    expect(() => validateCaddyAdminUrl('http://0.0.0.0:2019')).toThrow(/通配地址/)
    expect(() => validateCaddyAdminUrl('http://[::]:2019')).toThrow(/通配地址/)
    expect(() => validateCaddyAdminUrl('http://169.254.169.254/latest/meta-data')).toThrow(/回环地址/)
    expect(() => validateCaddyAdminUrl('http://192.168.1.5:2019')).toThrow(/回环地址/)
    expect(() => validateCaddyAdminUrl('file:///etc/passwd')).toThrow(/http 或 https/)
    expect(() => validateCaddyAdminUrl('http://user:pass@127.0.0.1:2019')).toThrow(/认证凭据/)

    // Explicit allowRemote still blocks wildcard bind addresses
    expect(validateCaddyAdminUrl('http://192.168.1.5:2019', { allowRemote: true })).toBe(
      'http://192.168.1.5:2019',
    )
    expect(() => validateCaddyAdminUrl('http://0.0.0.0:2019', { allowRemote: true })).toThrow(
      /通配地址/,
    )
  })
})

describe('Security: HKDF key separation & minimum APP_SECRET length', () => {
  it('derives distinct subkeys for auth and DB encryption', () => {
    const masterHex = getMasterSecret().toString('hex')
    const authSecret = getAuthSecret()
    const dbKeyHex = deriveSubKey('db-credentials-aes-256-gcm').toString('hex')

    expect(authSecret).not.toBe(masterHex)
    expect(dbKeyHex).not.toBe(masterHex)
    expect(authSecret).not.toBe(dbKeyHex)
  })

  it('rejects weak APP_SECRET shorter than 32 chars', () => {
    resetConfigForTests({ ...baseTestConfig, appSecretEnv: 'too-short' })
    resetMasterSecretForTests()
    expect(() => getMasterSecret()).toThrow(/32/)

    // Restore valid config
    resetConfigForTests({ ...baseTestConfig, appSecretEnv: '' })
    resetMasterSecretForTests()
  })
})

describe('Security: Strict Schema validation', () => {
  it('rejects prototype keys and CRLF in CustomHeaderSchema', () => {
    expect(CustomHeaderSchema.safeParse({ name: 'X-Custom-Header', value: 'ok' }).success).toBe(true)
    expect(CustomHeaderSchema.safeParse({ name: '__proto__', value: 'polluted' }).success).toBe(false)
    expect(CustomHeaderSchema.safeParse({ name: 'X-Bad\r\nInject', value: '1' }).success).toBe(false)
    expect(CustomHeaderSchema.safeParse({ name: 'X-Test', value: 'a\r\nSet-Cookie: x=1' }).success).toBe(false)
  })

  it('strictly validates IPv4/IPv6 CIDR ranges', () => {
    expect(IpCidrSchema.safeParse('192.168.1.0/24').success).toBe(true)
    expect(IpCidrSchema.safeParse('2001:db8::/32').success).toBe(true)
    expect(IpCidrSchema.safeParse('999.999.999.999').success).toBe(false)
    expect(IpCidrSchema.safeParse('192.168.1.0/33').success).toBe(false)
    expect(IpCidrSchema.safeParse('2001:db8::/129').success).toBe(false)
    expect(IpCidrSchema.safeParse('abc').success).toBe(false)
  })

  it('enforces max PEM size and strict bcrypt hash format', () => {
    expect(
      UploadCertificateSchema.safeParse({
        name: 'huge',
        certPem: 'A'.repeat(70_000),
        keyPem: 'B'.repeat(100),
      }).success,
    ).toBe(false)

    expect(
      BasicAuthUserInputSchema.safeParse({
        username: 'alice',
        passwordHash: '$2invalid-not-full-bcrypt',
      }).success,
    ).toBe(false)
  })
})

describe('Security: HTTP headers, CSRF, X-Forwarded-Host, Rate Limit, SETUP_TOKEN & ZeroSSL encryption', () => {
  let adminCookie = ''

  it('attaches defensive security headers on responses', async () => {
    const res = await app.request('http://127.0.0.1:9760/api/health')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('ignores spoofed X-Forwarded-Host when TRUST_PROXY is false', () => {
    const fakeReq = new Request('http://panel.example.com/api/proxies', {
      method: 'POST',
      headers: {
        Host: 'panel.example.com',
        'X-Forwarded-Host': 'evil.com',
        'X-Forwarded-Proto': 'https',
      },
    })
    expect(resolveExpectedRequestOrigin(fakeReq)).toBe('http://panel.example.com')
  })

  it('blocks cross-origin, same-site subdomain, protocol-mismatch, and text/plain CSRF attempts', async () => {
    // 1. Same-site subdomain POST (blog.example.com -> panel.example.com)
    const subRes = await app.request('http://panel.example.com/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: 'panel.example.com',
        Origin: 'http://blog.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    })
    expect(subRes.status).toBe(403)

    // 2. Spoofed X-Forwarded-Host with matching evil Origin
    const xfhRes = await app.request('http://panel.example.com/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: 'panel.example.com',
        'X-Forwarded-Host': 'evil.com',
        Origin: 'https://evil.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    })
    expect(xfhRes.status).toBe(403)

    // 3. Protocol downgrade (https host receiving http origin)
    const protoRes = await app.request('https://panel.example.com/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: 'panel.example.com',
        Origin: 'http://panel.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    })
    expect(protoRes.status).toBe(403)

    // 4. text/plain simple request (no CORS preflight) rejected with 415
    const plainRes = await app.request('http://127.0.0.1:9760/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'text/plain',
      },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    })
    expect(plainRes.status).toBe(415)

    // 5. Missing Origin, Referer, and X-Requested-With rejected with 403
    const noOriginRes = await app.request('http://127.0.0.1:9760/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:9760',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    })
    expect(noOriginRes.status).toBe(403)
  })

  it('always blocks /api/auth/sign-up/* even before setup', async () => {
    const res = await app.request('http://127.0.0.1:9760/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'stranger',
        email: 'stranger@example.com',
        password: 'password123',
      }),
    })
    expect(res.status).toBe(403)
  })

  it('enforces SETUP_TOKEN when configured', async () => {
    const badRes = await app.request('http://127.0.0.1:9760/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: 'secadmin',
        password: 'supersecretpassword',
        setupToken: 'wrong-token',
      }),
    })
    expect(badRes.status).toBe(403)

    const okRes = await app.request('http://127.0.0.1:9760/api/auth/setup', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: 'secadmin',
        password: 'supersecretpassword',
        setupToken: 'init-secret-token-123456',
      }),
    })
    expect(okRes.status).toBe(201)
    adminCookie = (okRes.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(';')[0])
      .join('; ')
  })

  it('encrypts zerosslEabHmacKey at rest, masks it in GET, preserves on empty update, and clears on flag', async () => {
    const secretHmac = 'zssl_hmac_super_secret_value_998877'
    const putRes = await app.request('http://127.0.0.1:9760/api/settings', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        zerosslEabKid: 'kid_12345',
        zerosslEabHmacKey: secretHmac,
      }),
    })
    expect(putRes.status).toBe(200)
    const putBody = await putRes.json()
    expect(putBody.settings.zerosslEabHmacKey).toBeUndefined()
    expect(putBody.settings.hasZerosslEabHmacKey).toBe(true)
    expect(putBody.settings.zerosslEabHmacKeyMasked).toContain('••••')
    expect(putBody.settings.zerosslEabHmacKeyMasked).not.toContain(secretHmac)

    // Verify database does NOT store plaintext secret
    const dbRows = await getDb().select().from(settings).where(eq(settings.key, 'global'))
    expect(dbRows[0].valueJson).not.toContain(secretHmac)
    expect(dbRows[0].valueJson).toContain('zerosslEabHmacKeyEncrypted')

    // Internal service still decrypts exact value
    expect((await getGlobalSettings()).zerosslEabHmacKey).toBe(secretHmac)

    // Saving other settings with empty hmac keeps existing secret
    await app.request('http://127.0.0.1:9760/api/settings', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ defaultHttpsPort: 9443 }),
    })
    expect((await getGlobalSettings()).zerosslEabHmacKey).toBe(secretHmac)

    // Explicit clear wipes it
    const clearRes = await app.request('http://127.0.0.1:9760/api/settings', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ clearZerosslEabHmacKey: true }),
    })
    const clearBody = await clearRes.json()
    expect(clearBody.settings.hasZerosslEabHmacKey).toBe(false)
    expect((await getGlobalSettings()).zerosslEabHmacKey).toBe('')
  })

  it('rejects remote or wildcard caddyAdminUrl via PUT /api/settings', async () => {
    const res = await app.request('http://127.0.0.1:9760/api/settings', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:9760',
        Origin: 'http://127.0.0.1:9760',
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ caddyAdminUrl: 'http://0.0.0.0:2019' }),
    })
    expect(res.status).toBe(400)
  })

  it('cannot bypass sign-in rate limit by rotating X-Forwarded-For when TRUST_PROXY is false', async () => {
    resetAuthRateLimitForTests()
    let got429 = false
    for (let i = 1; i <= 18; i += 1) {
      const res = await app.request('http://127.0.0.1:9760/api/auth/sign-in/username', {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:9760',
          Origin: 'http://127.0.0.1:9760',
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${i}`,
          'x-test-enable-rate-limit': 'true',
        },
        body: JSON.stringify({ username: 'secadmin', password: 'wrong-password' }),
      })
      if (res.status === 429) {
        got429 = true
        break
      }
    }
    expect(got429).toBe(true)
  })
})
