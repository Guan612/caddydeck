import { desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import {
  CreateProxyHostSchema,
  UpdateProxyHostSchema,
  type ProxyHostDTO,
} from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import {
  certificates,
  getDb,
  getGlobalSettings,
  newId,
  nowIso,
  proxyHosts,
  recordAuditLog,
  type CertificateRecord,
  type ProxyHostRecord,
  type StoredBasicAuthUser,
} from '@/server/db'
import { hashBasicAuthPassword } from '@/server/db/crypto'
import { resolveCertificateForProxyHost } from '@/server/services/caddy.builder'
import { generateCurrentCaddyConfig, syncCaddyConfig } from '@/server/services/caddy.service'

export const proxyRoutes = new Hono<AuthEnv>()
proxyRoutes.use('*', requireAuth)

function mapProxyHostToDTO(
  row: ProxyHostRecord,
  certs: CertificateRecord[],
  defaultHttpPort: number,
  defaultHttpsPort: number,
): ProxyHostDTO {
  const matched = row.enableHttps ? resolveCertificateForProxyHost(row, certs) : null
  return {
    id: row.id,
    name: row.name,
    domains: row.domains,
    listenPort: row.listenPort,
    httpPort: row.httpPort,
    effectiveHttpsPort: row.listenPort ?? defaultHttpsPort,
    effectiveHttpPort: row.httpPort ?? defaultHttpPort,
    upstreams: row.upstreams,
    enableHttps: row.enableHttps,
    forceHttps: row.forceHttps,
    certificateId: row.certificateId,
    resolvedCertificateId: matched?.id ?? null,
    resolvedCertificateName: matched?.name ?? null,
    websocketEnabled: row.websocketEnabled,
    sseEnabled: row.sseEnabled,
    upstreamTlsSkipVerify: row.upstreamTlsSkipVerify,
    customHeaders: row.customHeaders ?? [],
    basicAuthEnabled: row.basicAuthEnabled,
    basicAuthUsernames: (row.basicAuthUsers ?? []).map((u) => u.username),
    ipAclMode: row.ipAclMode,
    ipAclRules: row.ipAclRules ?? [],
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function compileBasicAuthUsers(
  inputs: Array<{ username: string; password?: string; passwordHash?: string }>,
  existingUsers: StoredBasicAuthUser[] = [],
): StoredBasicAuthUser[] {
  const existingMap = new Map(existingUsers.map((u) => [u.username, u.passwordHash]))
  const out: StoredBasicAuthUser[] = []
  const seen = new Set<string>()

  for (const item of inputs) {
    const username = item.username.trim()
    if (!username || seen.has(username)) continue
    seen.add(username)

    if (item.password && item.password.length > 0) {
      out.push({ username, passwordHash: hashBasicAuthPassword(item.password) })
    } else if (item.passwordHash && item.passwordHash.startsWith('$2')) {
      out.push({ username, passwordHash: item.passwordHash })
    } else if (existingMap.has(username)) {
      out.push({ username, passwordHash: existingMap.get(username)! })
    } else {
      throw new Error(`Basic Auth 用户 "${username}" 需要设置初始密码`)
    }
  }
  return out
}

proxyRoutes.get('/', async (c) => {
  const db = getDb()
  const [settings, hosts, certs] = await Promise.all([
    getGlobalSettings(),
    db.select().from(proxyHosts).orderBy(desc(proxyHosts.createdAt)),
    db.select().from(certificates),
  ])
  const items = hosts.map((h) =>
    mapProxyHostToDTO(h, certs, settings.defaultHttpPort, settings.defaultHttpsPort),
  )
  return c.json({ items })
})

proxyRoutes.get('/caddy/preview', async (c) => {
  const build = await generateCurrentCaddyConfig()
  return c.json(build)
})

proxyRoutes.post('/caddy/reload', async (c) => {
  const res = await syncCaddyConfig()
  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'caddy.reload',
    targetType: 'caddy',
    detail: res.ok
      ? `手动同步 Caddy 配置成功 (${res.build.activeRoutesCount} 条路由)`
      : `手动同步 Caddy 配置失败: ${res.error}`,
  })
  return c.json(res, res.ok ? 200 : 502)
})

proxyRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = CreateProxyHostSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  let compiledUsers: StoredBasicAuthUser[] = []
  try {
    compiledUsers = compileBasicAuthUsers(parsed.data.basicAuthUsers)
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
  }

  const db = getDb()
  const id = newId('pxy')
  const now = nowIso()

  await db.insert(proxyHosts).values({
    id,
    name: parsed.data.name,
    domains: parsed.data.domains,
    listenPort: parsed.data.listenPort ?? null,
    httpPort: parsed.data.httpPort ?? null,
    upstreams: parsed.data.upstreams,
    enableHttps: parsed.data.enableHttps,
    forceHttps: parsed.data.forceHttps,
    certificateId: parsed.data.certificateId ?? null,
    websocketEnabled: parsed.data.websocketEnabled,
    sseEnabled: parsed.data.sseEnabled,
    upstreamTlsSkipVerify: parsed.data.upstreamTlsSkipVerify,
    customHeaders: parsed.data.customHeaders,
    basicAuthEnabled: parsed.data.basicAuthEnabled,
    basicAuthUsers: compiledUsers,
    ipAclMode: parsed.data.ipAclMode,
    ipAclRules: parsed.data.ipAclRules,
    enabled: parsed.data.enabled,
    createdAt: now,
    updatedAt: now,
  })

  const sync = await syncCaddyConfig()
  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'proxy.create',
    targetType: 'proxy_host',
    targetId: id,
    detail: `创建反代站点: ${parsed.data.name} (${parsed.data.domains.join(', ')}) -> ${parsed.data.upstreams.join(', ')}`,
  })

  const [settings, certs, rows] = await Promise.all([
    getGlobalSettings(),
    db.select().from(certificates),
    db.select().from(proxyHosts).where(eq(proxyHosts.id, id)),
  ])
  return c.json(
    {
      item: mapProxyHostToDTO(rows[0], certs, settings.defaultHttpPort, settings.defaultHttpsPort),
      caddySync: { ok: sync.ok, error: sync.error, warnings: sync.build.warnings },
    },
    201,
  )
})

proxyRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => null)
  const parsed = UpdateProxyHostSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const existing = await db.select().from(proxyHosts).where(eq(proxyHosts.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定反向代理规则' }, 404)
  }

  const row = existing[0]
  const patch = parsed.data
  let compiledUsers = row.basicAuthUsers
  if (patch.basicAuthUsers !== undefined) {
    try {
      compiledUsers = compileBasicAuthUsers(patch.basicAuthUsers, row.basicAuthUsers)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  }

  await db
    .update(proxyHosts)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.domains !== undefined ? { domains: patch.domains } : {}),
      ...(patch.listenPort !== undefined ? { listenPort: patch.listenPort } : {}),
      ...(patch.httpPort !== undefined ? { httpPort: patch.httpPort } : {}),
      ...(patch.upstreams !== undefined ? { upstreams: patch.upstreams } : {}),
      ...(patch.enableHttps !== undefined ? { enableHttps: patch.enableHttps } : {}),
      ...(patch.forceHttps !== undefined ? { forceHttps: patch.forceHttps } : {}),
      ...(patch.certificateId !== undefined ? { certificateId: patch.certificateId } : {}),
      ...(patch.websocketEnabled !== undefined ? { websocketEnabled: patch.websocketEnabled } : {}),
      ...(patch.sseEnabled !== undefined ? { sseEnabled: patch.sseEnabled } : {}),
      ...(patch.upstreamTlsSkipVerify !== undefined
        ? { upstreamTlsSkipVerify: patch.upstreamTlsSkipVerify }
        : {}),
      ...(patch.customHeaders !== undefined ? { customHeaders: patch.customHeaders } : {}),
      ...(patch.basicAuthEnabled !== undefined ? { basicAuthEnabled: patch.basicAuthEnabled } : {}),
      ...(patch.basicAuthUsers !== undefined ? { basicAuthUsers: compiledUsers } : {}),
      ...(patch.ipAclMode !== undefined ? { ipAclMode: patch.ipAclMode } : {}),
      ...(patch.ipAclRules !== undefined ? { ipAclRules: patch.ipAclRules } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(proxyHosts.id, id))

  const sync = await syncCaddyConfig()
  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'proxy.update',
    targetType: 'proxy_host',
    targetId: id,
    detail: `更新反代站点: ${patch.name ?? row.name}`,
  })

  const [settings, certs, updated] = await Promise.all([
    getGlobalSettings(),
    db.select().from(certificates),
    db.select().from(proxyHosts).where(eq(proxyHosts.id, id)),
  ])
  return c.json({
    item: mapProxyHostToDTO(updated[0], certs, settings.defaultHttpPort, settings.defaultHttpsPort),
    caddySync: { ok: sync.ok, error: sync.error, warnings: sync.build.warnings },
  })
})

proxyRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const db = getDb()
  const existing = await db.select().from(proxyHosts).where(eq(proxyHosts.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定反向代理规则' }, 404)
  }

  await db.delete(proxyHosts).where(eq(proxyHosts.id, id))
  const sync = await syncCaddyConfig()

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'proxy.delete',
    targetType: 'proxy_host',
    targetId: id,
    detail: `删除反代站点: ${existing[0].name}`,
  })

  return c.json({
    ok: true,
    caddySync: { ok: sync.ok, error: sync.error },
  })
})
