import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { getConfig } from '../config'

const ALGO = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16
const MIN_APP_SECRET_LENGTH = 32
const HKDF_SALT = Buffer.from('caddydeck-master-key-v2', 'utf8')

let cachedMasterKey: Buffer | null = null
const derivedKeyCache = new Map<string, Buffer>()

export function ensureSecureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dirPath, 0o700)
  } catch {
    // Ignore chmod errors on Windows filesystems
  }
}

export function ensureSecureFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // Ignore chmod errors on Windows filesystems
  }
}

export function getMasterSecret(): Buffer {
  if (cachedMasterKey) return cachedMasterKey

  const cfg = getConfig()
  let rawSecret = cfg.appSecretEnv.trim()

  if (rawSecret) {
    if (rawSecret.length < MIN_APP_SECRET_LENGTH) {
      throw new Error(`APP_SECRET 长度至少需要 ${MIN_APP_SECRET_LENGTH} 个字符`)
    }
  } else {
    ensureSecureDir(path.dirname(cfg.secretKeyPath))
    if (fs.existsSync(cfg.secretKeyPath)) {
      rawSecret = fs.readFileSync(cfg.secretKeyPath, 'utf8').trim()
      ensureSecureFile(cfg.secretKeyPath)
    } else {
      rawSecret = crypto.randomBytes(32).toString('hex')
      fs.writeFileSync(cfg.secretKeyPath, rawSecret, { mode: 0o600 })
      ensureSecureFile(cfg.secretKeyPath)
    }
  }

  cachedMasterKey = crypto.createHash('sha256').update(rawSecret).digest()
  return cachedMasterKey
}

export function deriveSubKey(purpose: string): Buffer {
  const cached = derivedKeyCache.get(purpose)
  if (cached) return cached
  const master = getMasterSecret()
  const subKey = Buffer.from(
    crypto.hkdfSync('sha256', master, HKDF_SALT, Buffer.from(purpose, 'utf8'), 32),
  )
  derivedKeyCache.set(purpose, subKey)
  return subKey
}

export function getAuthSecret(): string {
  return deriveSubKey('better-auth-session-signing').toString('hex')
}

export function resetMasterSecretForTests(): void {
  cachedMasterKey = null
  derivedKeyCache.clear()
}

export function encryptJson(payload: unknown): string {
  const key = deriveSubKey('db-credentials-aes-256-gcm')
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGO, key, iv)
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const authTag = cipher.getAuthTag()
  // Format: v1:<iv_b64>:<tag_b64>:<ciphertext_b64>
  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`
}

export function decryptJson<T>(encoded: string): T {
  const parts = encoded.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('无效的加密数据格式')
  }
  const key = deriveSubKey('db-credentials-aes-256-gcm')
  const iv = Buffer.from(parts[1], 'base64')
  const authTag = Buffer.from(parts[2], 'base64')
  const ciphertext = Buffer.from(parts[3], 'base64')

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error('加密参数长度校验失败')
  }

  const decipher = crypto.createDecipheriv(ALGO, key, iv)
  decipher.setAuthTag(authTag)
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return JSON.parse(decrypted.toString('utf8')) as T
}

// Scrypt password hashing for Dashboard admin accounts (zero native deps)
export function hashAdminPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(password, salt, 64).toString('hex')
  return `scrypt:${salt}:${derived}`
}

export function verifyAdminPassword(password: string, stored: string): boolean {
  const parts = stored.split(':')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, expectedHex] = parts
  const actual = crypto.scryptSync(password, salt, 64)
  const expected = Buffer.from(expectedHex, 'hex')
  if (actual.length !== expected.length) return false
  return crypto.timingSafeEqual(actual, expected)
}

// Bcrypt hashing for Caddy native http_basic auth accounts
export function hashBasicAuthPassword(password: string): string {
  return bcrypt.hashSync(password, 10)
}

export function verifyBasicAuthPassword(password: string, hash: string): boolean {
  return bcrypt.compareSync(password, hash)
}
