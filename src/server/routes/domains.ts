import { desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { computeDaysRemaining, formatFqdn } from '@/lib/format'
import {
  CreateManagedDomainSchema,
  UpdateManagedDomainSchema,
  type ManagedDomainDTO,
} from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import {
  certificates,
  ddnsRules,
  dnsProviders,
  getDb,
  getGlobalSettings,
  managedDomains,
  newId,
  nowIso,
  proxyHosts,
  recordAuditLog,
} from '@/server/db'
import { getDnsProviderAdapterById } from '@/server/providers/dns'

export const domainRoutes = new Hono<AuthEnv>()
domainRoutes.use('*', requireAuth)

export async function ensureManagedDomainExists(
  domain: string,
  providerId: string,
): Promise<void> {
  const cleanDomain = domain.trim().toLowerCase().replace(/\.$/, '')
  if (!cleanDomain || !providerId) return
  const db = getDb()
  const existing = await db
    .select({ id: managedDomains.id })
    .from(managedDomains)
    .where(eq(managedDomains.domain, cleanDomain))
    .limit(1)
  if (existing.length > 0) return

  const now = nowIso()
  await db
    .insert(managedDomains)
    .values({
      id: newId('dom'),
      domain: cleanDomain,
      providerId,
      remark: '',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
}

function belongsToRootDomain(hostnameOrPattern: string, rootDomain: string): boolean {
  const clean = hostnameOrPattern.trim().toLowerCase().replace(/^\*\./, '')
  const root = rootDomain.trim().toLowerCase()
  return clean === root || clean.endsWith(`.${root}`)
}

domainRoutes.get('/', async (c) => {
  const db = getDb()

  // Backfill any domains already configured in DDNS rules so existing users see them immediately
  const existingRules = await db.select().from(ddnsRules)
  for (const r of existingRules) {
    await ensureManagedDomainExists(r.domain, r.providerId)
  }

  const [domains, providers, certs, proxies, settings] = await Promise.all([
    db.select().from(managedDomains).orderBy(desc(managedDomains.createdAt)),
    db.select().from(dnsProviders),
    db.select().from(certificates).orderBy(desc(certificates.createdAt)),
    db.select().from(proxyHosts).orderBy(desc(proxyHosts.createdAt)),
    getGlobalSettings(),
  ])

  const providerMap = new Map(providers.map((p) => [p.id, p]))

  const items: ManagedDomainDTO[] = domains.map((d) => {
    const provider = providerMap.get(d.providerId)
    const root = d.domain.toLowerCase()

    const relatedRules = existingRules
      .filter((r) => r.domain.toLowerCase() === root)
      .map((r) => ({
        id: r.id,
        name: r.name,
        subdomain: r.subdomain,
        fqdn: formatFqdn(r.domain, r.subdomain),
        recordType: r.recordType,
        lastIp: r.lastIp,
        lastStatus: r.lastStatus,
        enabled: r.enabled,
      }))

    const relatedCerts = certs
      .filter((cert) => cert.domains.some((entry) => belongsToRootDomain(entry, root)))
      .map((cert) => {
        const daysRemaining = computeDaysRemaining(cert.notAfter)
        const status =
          cert.status === 'active' && daysRemaining !== null && daysRemaining <= cert.renewBeforeDays
            ? 'expiring'
            : cert.status
        return {
          id: cert.id,
          name: cert.name,
          domains: cert.domains,
          status,
          daysRemaining,
        }
      })

    const relatedProxies = proxies
      .filter((p) => p.domains.some((entry) => belongsToRootDomain(entry, root)))
      .map((p) => ({
        id: p.id,
        name: p.name,
        domains: p.domains,
        effectiveHttpsPort: p.listenPort ?? settings.defaultHttpsPort,
        enableHttps: p.enableHttps,
        enabled: p.enabled,
      }))

    return {
      id: d.id,
      domain: d.domain,
      providerId: d.providerId,
      providerName: provider?.name ?? '未知凭据',
      providerType: provider?.type ?? 'cloudflare',
      remark: d.remark,
      ddnsRules: relatedRules,
      certificates: relatedCerts,
      proxyHosts: relatedProxies,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    }
  })

  return c.json({ items })
})

domainRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = CreateManagedDomainSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const provider = await db
    .select({ id: dnsProviders.id })
    .from(dnsProviders)
    .where(eq(dnsProviders.id, parsed.data.providerId))
    .limit(1)
  if (provider.length === 0) {
    return c.json({ error: '所选 DNS 服务商凭据不存在' }, 400)
  }

  const dup = await db
    .select({ id: managedDomains.id })
    .from(managedDomains)
    .where(eq(managedDomains.domain, parsed.data.domain))
    .limit(1)
  if (dup.length > 0) {
    return c.json({ error: `根域名 ${parsed.data.domain} 已存在` }, 409)
  }

  const id = newId('dom')
  const now = nowIso()
  await db.insert(managedDomains).values({
    id,
    domain: parsed.data.domain,
    providerId: parsed.data.providerId,
    remark: parsed.data.remark ?? '',
    createdAt: now,
    updatedAt: now,
  })

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'domain.create',
    targetType: 'managed_domain',
    targetId: id,
    detail: `添加托管根域名: ${parsed.data.domain}`,
  })

  return c.json({ id, domain: parsed.data.domain }, 201)
})

domainRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => null)
  const parsed = UpdateManagedDomainSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const existing = await db
    .select()
    .from(managedDomains)
    .where(eq(managedDomains.id, id))
    .limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定根域名' }, 404)
  }

  await db
    .update(managedDomains)
    .set({
      ...(parsed.data.providerId !== undefined ? { providerId: parsed.data.providerId } : {}),
      ...(parsed.data.remark !== undefined ? { remark: parsed.data.remark } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(managedDomains.id, id))

  return c.json({ ok: true })
})

domainRoutes.post('/sync/:providerId', async (c) => {
  const providerId = c.req.param('providerId')
  try {
    const { row, adapter } = await getDnsProviderAdapterById(providerId)
    const remoteDomains = await adapter.listDomains()
    const db = getDb()
    const existing = await db.select().from(managedDomains)
    const existingSet = new Set(existing.map((e) => e.domain.toLowerCase()))

    let added = 0
    const now = nowIso()
    for (const dom of remoteDomains) {
      const clean = dom.trim().toLowerCase()
      if (!clean || existingSet.has(clean)) continue
      await db
        .insert(managedDomains)
        .values({
          id: newId('dom'),
          domain: clean,
          providerId: row.id,
          remark: `自动同步自 ${row.name}`,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
      existingSet.add(clean)
      added += 1
    }

    const user = c.get('user')
    await recordAuditLog({
      actor: user.username,
      action: 'domain.sync',
      targetType: 'dns_provider',
      targetId: row.id,
      detail: `从 ${row.name} 同步根域名: 共发现 ${remoteDomains.length} 个，新增 ${added} 个`,
    })

    return c.json({
      total: remoteDomains.length,
      added,
      domains: remoteDomains,
    })
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400,
    )
  }
})

domainRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const db = getDb()
  const existing = await db
    .select()
    .from(managedDomains)
    .where(eq(managedDomains.id, id))
    .limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定根域名' }, 404)
  }

  await db.delete(managedDomains).where(eq(managedDomains.id, id))

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'domain.delete',
    targetType: 'managed_domain',
    targetId: id,
    detail: `移除托管根域名: ${existing[0].domain}`,
  })

  return c.json({ ok: true })
})
