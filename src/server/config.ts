import path from 'node:path'

export interface AppConfig {
  host: string
  port: number
  dataDir: string
  dbPath: string
  certsDir: string
  caddyCertsDir: string
  acmeDir: string
  secretKeyPath: string
  caddyAdminUrl: string
  acmeChallengeUpstream: string
  appSecretEnv: string
  cookieSecure: boolean
  trustProxy: boolean
  allowRemoteCaddyAdmin: boolean
  setupToken: string
  trustedOrigins: string[]
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT || 9659)
  const dataDir = path.resolve(env.DATA_DIR || './data')
  const certsDir = path.join(dataDir, 'certs')
  const caddyCertsDir = env.CADDY_CERTS_DIR?.trim()
    ? env.CADDY_CERTS_DIR.trim()
    : certsDir
  const trustedOrigins = (env.TRUSTED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  return {
    host: env.HOST || '0.0.0.0',
    port: Number.isFinite(port) && port > 0 ? port : 9659,
    dataDir,
    dbPath: path.join(dataDir, 'dashboard.sqlite'),
    certsDir,
    caddyCertsDir,
    acmeDir: path.join(dataDir, 'acme'),
    secretKeyPath: path.join(dataDir, '.secret.key'),
    caddyAdminUrl: (env.CADDY_ADMIN_URL || 'http://127.0.0.1:2019').replace(/\/+$/, ''),
    acmeChallengeUpstream: env.ACME_CHALLENGE_UPSTREAM || `127.0.0.1:${Number.isFinite(port) && port > 0 ? port : 9659}`,
    appSecretEnv: env.APP_SECRET || '',
    cookieSecure: env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === 'true',
    allowRemoteCaddyAdmin: env.ALLOW_REMOTE_CADDY_ADMIN === 'true',
    setupToken: (env.SETUP_TOKEN || '').trim(),
    trustedOrigins,
  }
}

let cachedConfig: AppConfig | null = null

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = loadConfig()
  }
  return cachedConfig
}

export function resetConfigForTests(overrides?: Partial<AppConfig>): AppConfig {
  cachedConfig = { ...loadConfig(), ...overrides }
  return cachedConfig
}
