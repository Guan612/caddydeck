import crypto from 'node:crypto'
import net from 'node:net'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context, MiddlewareHandler } from 'hono'
import { getConfig } from './config'

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (clean === 'localhost' || clean === '::1') return true
  if (net.isIPv4(clean)) {
    return clean.startsWith('127.')
  }
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice(7)
    return net.isIPv4(mapped) && mapped.startsWith('127.')
  }
  return false
}

function isWildcardBindHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return clean === '0.0.0.0' || clean === '::' || clean === '::ffff:0.0.0.0'
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number)
    const [a, b] = parts
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a >= 224) return true // Multicast / reserved
    return false
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true
    if (clean.startsWith('ff')) return true // Multicast
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(clean.slice(7))
    }
    return false
  }
  return false
}

/**
 * Validates Caddy Admin API URL to prevent SSRF and accidental public exposure of unauthenticated Caddy Admin API.
 */
export function validateCaddyAdminUrl(
  rawUrl: string,
  options: { allowRemote?: boolean } = {},
): string {
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('请输入合法的 Caddy Admin URL')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Caddy Admin URL 仅支持 http 或 https 协议')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Caddy Admin URL 不允许包含认证凭据')
  }
  if (parsed.search || parsed.hash || trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('Caddy Admin URL 不允许包含查询参数或锚点')
  }
  if (isWildcardBindHost(parsed.hostname)) {
    throw new Error('禁止将 Caddy Admin API 监听在通配地址 (0.0.0.0 / ::)')
  }

  const allowRemote = options.allowRemote ?? getConfig().allowRemoteCaddyAdmin
  if (!allowRemote && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      '默认仅允许本机回环地址 (127.0.0.1 / localhost / [::1]) 作为 Caddy Admin API；如需远程访问请设置环境变量 ALLOW_REMOTE_CADDY_ADMIN=true',
    )
  }

  return parsed.origin
}

/**
 * Validates optional GitHub download mirror prefix to prevent SSRF / arbitrary binary URL injection.
 */
export function validateGhProxyUrl(raw?: string): string | null {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('GitHub 加速镜像地址格式无效，请使用完整的 https:// 地址')
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('出于安全要求，GitHub 加速镜像仅支持 HTTPS 协议')
  }
  if (parsed.username || parsed.password) {
    throw new Error('GitHub 加速镜像地址不允许包含用户名或密码')
  }
  if (parsed.search || parsed.hash || trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('GitHub 加速镜像地址不允许包含 ? 或 # 参数')
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isPrivateOrReservedIp(host)
  ) {
    throw new Error('GitHub 加速镜像地址不允许指向本机或内网地址')
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${normalizedPath}`
}

/**
 * Computes the expected request origin based on Host + actual protocol (only trusting X-Forwarded-* when TRUST_PROXY=true).
 */
export function resolveExpectedRequestOrigin(request: Request): string | null {
  const cfg = getConfig()
  const rawHost = cfg.trustProxy
    ? request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host')
    : request.headers.get('host')

  if (!rawHost) return null
  const cleanHost = rawHost.trim()
  if (!cleanHost || /[\s/\\@]/.test(cleanHost)) return null

  let protocol = 'http:'
  try {
    protocol = new URL(request.url).protocol
  } catch {
    protocol = 'http:'
  }

  if (cfg.trustProxy) {
    const fwdProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
    if (fwdProto === 'https' || fwdProto === 'http') {
      protocol = `${fwdProto}:`
    }
  } else if (cfg.cookieSecure) {
    protocol = 'https:'
  }

  try {
    return new URL(`${protocol}//${cleanHost}`).origin
  } catch {
    return null
  }
}

export function isTrustedRequestOrigin(request: Request, candidateOrigin: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(candidateOrigin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }

  const cfg = getConfig()
  const explicitSet = new Set<string>([
    `http://127.0.0.1:${cfg.port}`,
    `http://localhost:${cfg.port}`,
    ...cfg.trustedOrigins,
  ])
  if (explicitSet.has(parsed.origin)) return true

  const expected = resolveExpectedRequestOrigin(request)
  if (expected && parsed.origin.toLowerCase() === expected.toLowerCase()) {
    return true
  }
  return false
}

export function extractClientIp(c: Context): string {
  const cfg = getConfig()
  if (cfg.trustProxy) {
    const xff = c.req.header('x-forwarded-for')
    if (xff) {
      const first = xff.split(',')[0]?.trim()
      if (first && (net.isIPv4(first) || net.isIPv6(first))) {
        return first.toLowerCase()
      }
    }
    const realIp = c.req.header('x-real-ip')?.trim()
    if (realIp && (net.isIPv4(realIp) || net.isIPv6(realIp))) {
      return realIp.toLowerCase()
    }
  }

  try {
    const info = getConnInfo(c)
    const addr = info.remote?.address
    if (addr) return addr.toLowerCase()
  } catch {
    // Non-socket environment (e.g. unit tests calling app.request directly)
  }

  return '127.0.0.1'
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/**
 * Adds defensive HTTP security headers to API & page responses.
 */
export const securityHeadersMiddleware: MiddlewareHandler = async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Frame-Options', 'DENY')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  if (!c.req.path.startsWith('/api/') && !c.req.path.startsWith('/.well-known/')) {
    c.header(
      'Content-Security-Policy',
      "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
    )
  }
}

/**
 * Protects all state-changing API endpoints from cross-site and same-site subdomain CSRF attacks:
 * 1. Verifies Origin (or Referer) matches exact protocol+host of this panel (or TRUSTED_ORIGINS).
 * 2. Requires X-Requested-With when both Origin and Referer are absent.
 * 3. Rejects non-JSON request bodies (blocks text/plain / form-urlencoded simple requests).
 */
export const csrfProtectionMiddleware: MiddlewareHandler = async (c, next) => {
  if (!STATE_CHANGING_METHODS.has(c.req.method.toUpperCase())) {
    await next()
    return
  }

  const origin = c.req.header('origin')
  const referer = c.req.header('referer')

  if (origin) {
    if (!isTrustedRequestOrigin(c.req.raw, origin)) {
      return c.json({ error: '跨站请求被拒绝 (Origin 校验失败)' }, 403)
    }
  } else if (referer) {
    let refOrigin: string | null = null
    try {
      refOrigin = new URL(referer).origin
    } catch {
      refOrigin = null
    }
    if (!refOrigin || !isTrustedRequestOrigin(c.req.raw, refOrigin)) {
      return c.json({ error: '跨站请求被拒绝 (Referer 校验失败)' }, 403)
    }
  } else {
    const xrw = c.req.header('x-requested-with')
    if (xrw !== 'XMLHttpRequest' && xrw !== 'CaddyDeck') {
      return c.json({ error: '缺少请求来源校验头 (Origin / X-Requested-With)' }, 403)
    }
  }

  const contentLength = Number(c.req.header('content-length') || '0')
  const hasTransferEncoding = Boolean(c.req.header('transfer-encoding'))
  const contentType = (c.req.header('content-type') || '').toLowerCase()
  const expectsBody = contentLength > 0 || hasTransferEncoding || contentType.length > 0

  if (expectsBody && !contentType.startsWith('application/json')) {
    return c.json({ error: '仅接受 application/json 格式的请求体' }, 415)
  }

  await next()
}

interface RateLimitBucket {
  count: number
  resetAt: number
}

export function createIpRateLimiter(options: {
  windowMs: number
  max: number
  keyPrefix: string
}): {
  middleware: MiddlewareHandler
  reset: () => void
} {
  const buckets = new Map<string, RateLimitBucket>()

  const prune = (now: number) => {
    if (buckets.size < 1024) return
    for (const [k, v] of buckets.entries()) {
      if (now >= v.resetAt) buckets.delete(k)
    }
  }

  const middleware: MiddlewareHandler = async (c, next) => {
    const now = Date.now()
    prune(now)
    const ip = extractClientIp(c)
    const key = `${options.keyPrefix}:${ip}`
    const current = buckets.get(key)

    if (!current || now >= current.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs })
      await next()
      return
    }

    if (current.count >= options.max) {
      const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000))
      c.header('Retry-After', String(retryAfter))
      return c.json(
        { error: `请求过于频繁，请 ${retryAfter} 秒后重试` },
        429,
      )
    }

    current.count += 1
    await next()
  }

  return {
    middleware,
    reset: () => buckets.clear(),
  }
}
