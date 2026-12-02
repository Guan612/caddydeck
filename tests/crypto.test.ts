import { describe, expect, it } from 'vitest'
import {
  decryptJson,
  encryptJson,
  hashAdminPassword,
  hashBasicAuthPassword,
  verifyAdminPassword,
  verifyBasicAuthPassword,
} from '@/server/db/crypto'
import { resetConfigForTests } from '@/server/config'
import { resetMasterSecretForTests } from '@/server/db/crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

// Use an isolated temp data dir for this test suite
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-crypto-'))
resetConfigForTests({
  dataDir: tmpDir,
  dbPath: path.join(tmpDir, 'test.sqlite'),
  certsDir: path.join(tmpDir, 'certs'),
  acmeDir: path.join(tmpDir, 'acme'),
  secretKeyPath: path.join(tmpDir, '.secret.key'),
})

describe('AES-256-GCM credential encryption', () => {
  it('roundtrips arbitrary JSON payloads', () => {
    const payload = {
      apiToken: 'cf-test-token-abcdef123456',
      accessKeyId: 'LTAI5tExample',
      nested: { arr: [1, 2, 3], ok: true },
    }
    const enc = encryptJson(payload)
    expect(enc).toMatch(/^v1:/)
    const dec = decryptJson<typeof payload>(enc)
    expect(dec).toEqual(payload)
  })

  it('produces different ciphertext for the same plaintext (random IV)', () => {
    const a = encryptJson({ secret: 'same-value' })
    const b = encryptJson({ secret: 'same-value' })
    expect(a).not.toBe(b)
  })

  it('rejects tampered ciphertext via GCM auth tag', () => {
    const enc = encryptJson({ secret: 'top-secret' })
    const parts = enc.split(':')
    const ciphertext = Buffer.from(parts[3], 'base64')
    ciphertext[0] ^= 0xff
    const tampered = `v1:${parts[1]}:${parts[2]}:${ciphertext.toString('base64')}`
    expect(() => decryptJson(tampered)).toThrow()
  })

  it('rejects malformed formats', () => {
    expect(() => decryptJson('not-valid')).toThrow()
    expect(() => decryptJson('v2:aa:bb:cc')).toThrow()
  })
})

describe('admin password hashing (scrypt)', () => {
  it('verifies correct password and rejects wrong one', () => {
    const hash = hashAdminPassword('S3cure-Passw0rd!')
    expect(hash.startsWith('scrypt:')).toBe(true)
    expect(verifyAdminPassword('S3cure-Passw0rd!', hash)).toBe(true)
    expect(verifyAdminPassword('wrong-password', hash)).toBe(false)
  })

  it('generates unique salts for identical passwords', () => {
    const h1 = hashAdminPassword('same-password')
    const h2 = hashAdminPassword('same-password')
    expect(h1).not.toBe(h2)
  })

  it('rejects malformed stored hashes', () => {
    expect(verifyAdminPassword('x', 'not-a-valid-hash')).toBe(false)
    expect(verifyAdminPassword('x', 'md5:abc:def')).toBe(false)
  })
})

describe('basic auth password hashing (bcrypt for Caddy http_basic)', () => {
  it('produces bcrypt-format hash verifiable by bcrypt', () => {
    const hash = hashBasicAuthPassword('proxy-user-pass')
    expect(hash.startsWith('$2')).toBe(true)
    expect(verifyBasicAuthPassword('proxy-user-pass', hash)).toBe(true)
    expect(verifyBasicAuthPassword('incorrect', hash)).toBe(false)
  })

  it('output is directly usable as Caddy http_basic account password', () => {
    const hash = hashBasicAuthPassword('test1234')
    // Caddy requires bcrypt hashes starting with $2a$/$2b$/$2y$
    expect(hash).toMatch(/^\$2[aby]\$/)
  })
})

describe('master secret persistence', () => {
  it('auto-generates and persists the secret key file', () => {
    resetMasterSecretForTests()
    const secret1 = fs.readFileSync(path.join(tmpDir, '.secret.key'), 'utf8').trim()
    expect(secret1.length).toBeGreaterThanOrEqual(64)

    // Data encrypted before rotation stays decryptable afterwards (same key file)
    const enc = encryptJson({ check: 'persistence' })
    resetMasterSecretForTests()
    expect(decryptJson<{ check: string }>(enc).check).toBe('persistence')
  })
})
