import { desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import {
  CreateDnsProviderSchema,
  UpdateDnsProviderSchema,
  type DnsProviderDTO,
} from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import {
  certificates,
  ddnsRules,
  dnsProviders,
  getDb,
  managedDomains,
  newId,
  nowIso,
  recordAuditLog,
} from '@/server/db'
import { decryptJson, encryptJson } from '@/server/db/crypto'
import { getDnsProviderAdapterById, maskProviderCredentials } from '@/server/providers/dns'

export const providerRoutes = new Hono<AuthEnv>()
providerRoutes.use('*', requireAuth)

providerRoutes.get('/', async (c) => {
  const db = getDb()
  const [rows, rules, certs, domains] = await Promise.all([
    db.select().from(dnsProviders).orderBy(desc(dnsProviders.createdAt)),
    db.select({ providerId: ddnsRules.providerId }).from(ddnsRules),
    db.select({ providerId: certificates.providerId }).from(certificates),
    db.select({ providerId: managedDomains.providerId }).from(managedDomains),
  ])

  const ddnsCounts = new Map<string, number>()
  for (const r of rules) {
    ddnsCounts.set(r.providerId, (ddnsCounts.get(r.providerId) ?? 0) + 1)
  }
  const certCounts = new Map<string, number>()
  for (const cert of certs) {
    if (cert.providerId) {
      certCounts.set(cert.providerId, (certCounts.get(cert.providerId) ?? 0) + 1)
    }
  }
  const domainCounts = new Map<string, number>()
  for (const d of domains) {
    domainCounts.set(d.providerId, (domainCounts.get(d.providerId) ?? 0) + 1)
  }

  const list: DnsProviderDTO[] = rows.map((row) => {
    const rawCreds = decryptJson<Record<string, string>>(row.credentialsEncrypted)
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      maskedCredentials: maskProviderCredentials(row.type, rawCreds),
      ddnsCount: ddnsCounts.get(row.id) ?? 0,
      certCount: certCounts.get(row.id) ?? 0,
      domainCount: domainCounts.get(row.id) ?? 0,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  })

  return c.json({ items: list })
})

providerRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = CreateDnsProviderSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const id = newId('dns')
  const now = nowIso()

  await db.insert(dnsProviders).values({
    id,
    name: parsed.data.name,
    type: parsed.data.type,
    credentialsEncrypted: encryptJson(parsed.data.credentials),
    createdAt: now,
    updatedAt: now,
  })

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'provider.create',
    targetType: 'dns_provider',
    targetId: id,
    detail: `新增 DNS 服务商凭据: ${parsed.data.name} (${parsed.data.type})`,
  })

  const dto: DnsProviderDTO = {
    id,
    name: parsed.data.name,
    type: parsed.data.type,
    maskedCredentials: maskProviderCredentials(
      parsed.data.type,
      parsed.data.credentials as Record<string, string>,
    ),
    ddnsCount: 0,
    certCount: 0,
    domainCount: 0,
    createdAt: now,
    updatedAt: now,
  }
  return c.json({ item: dto }, 201)
})

providerRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => null)
  const parsed = UpdateDnsProviderSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const existing = await db.select().from(dnsProviders).where(eq(dnsProviders.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定 DNS 服务商凭据' }, 404)
  }

  const row = existing[0]
  const currentCreds = decryptJson<Record<string, string>>(row.credentialsEncrypted)
  const nextCreds = { ...currentCreds }
  if (parsed.data.credentials) {
    for (const [k, v] of Object.entries(parsed.data.credentials)) {
      if (v && v.trim().length > 0) {
        nextCreds[k] = v.trim()
      }
    }
  }

  const now = nowIso()
  await db
    .update(dnsProviders)
    .set({
      name: parsed.data.name ?? row.name,
      credentialsEncrypted: encryptJson(nextCreds),
      updatedAt: now,
    })
    .where(eq(dnsProviders.id, id))

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'provider.update',
    targetType: 'dns_provider',
    targetId: id,
    detail: `更新 DNS 服务商凭据: ${parsed.data.name ?? row.name}`,
  })

  return c.json({ ok: true })
})

providerRoutes.post('/:id/test', async (c) => {
  const id = c.req.param('id')
  try {
    const { adapter } = await getDnsProviderAdapterById(id)
    const res = await adapter.testConnection()
    return c.json(res, res.ok ? 200 : 400)
  } catch (err) {
    return c.json({ ok: false, message: err instanceof Error ? err.message : String(err) }, 404)
  }
})

providerRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const db = getDb()
  const existing = await db.select().from(dnsProviders).where(eq(dnsProviders.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定 DNS 服务商凭据' }, 404)
  }

  const boundRules = await db
    .select({ id: ddnsRules.id })
    .from(ddnsRules)
    .where(eq(ddnsRules.providerId, id))
    .limit(1)
  if (boundRules.length > 0) {
    return c.json({ error: '该凭据仍被 DDNS 规则引用，请先解绑或删除相关 DDNS 规则' }, 409)
  }

  await db.delete(managedDomains).where(eq(managedDomains.providerId, id))
  await db.delete(dnsProviders).where(eq(dnsProviders.id, id))

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'provider.delete',
    targetType: 'dns_provider',
    targetId: id,
    detail: `删除 DNS 服务商凭据: ${existing[0].name}`,
  })

  return c.json({ ok: true })
})
