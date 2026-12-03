import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { formatFqdn } from '@/lib/format'
import { CreateDdnsRuleSchema, UpdateDdnsRuleSchema } from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import { ddnsRules, dnsProviders, getDb, newId, nowIso, recordAuditLog } from '@/server/db'
import { ensureManagedDomainExists } from './domains'
import {
  deleteDdnsRuleWithRemote,
  listDdnsLogsForRule,
  listDdnsRules,
  syncDdnsRule,
} from '@/server/services/ddns.service'

export const ddnsRoutes = new Hono<AuthEnv>()
ddnsRoutes.use('*', requireAuth)

ddnsRoutes.get('/', async (c) => {
  const items = await listDdnsRules()
  return c.json({ items })
})

ddnsRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = CreateDdnsRuleSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const provider = await db
    .select({ id: dnsProviders.id, type: dnsProviders.type })
    .from(dnsProviders)
    .where(eq(dnsProviders.id, parsed.data.providerId))
    .limit(1)
  if (provider.length === 0) {
    return c.json({ error: '所选 DNS 服务商凭据不存在' }, 400)
  }

  const id = newId('ddns')
  const now = nowIso()

  await db.insert(ddnsRules).values({
    id,
    name: parsed.data.name,
    providerId: parsed.data.providerId,
    domain: parsed.data.domain,
    subdomain: parsed.data.subdomain || '@',
    recordType: parsed.data.recordType,
    ipSource: parsed.data.ipSource,
    interfaceName: parsed.data.ipSource === 'interface' ? parsed.data.interfaceName || null : null,
    ttl: parsed.data.ttl,
    proxied: provider[0].type === 'cloudflare' ? parsed.data.proxied : false,
    intervalSec: parsed.data.intervalSec,
    enabled: parsed.data.enabled,
    lastStatus: 'idle',
    createdAt: now,
    updatedAt: now,
  })

  await ensureManagedDomainExists(parsed.data.domain, parsed.data.providerId)

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'ddns.create',
    targetType: 'ddns_rule',
    targetId: id,
    detail: `创建 DDNS 规则: ${formatFqdn(parsed.data.domain, parsed.data.subdomain)} (${parsed.data.recordType})`,
  })

  const items = await listDdnsRules()
  const created = items.find((item) => item.id === id)
  return c.json({ item: created }, 201)
})

ddnsRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => null)
  const parsed = UpdateDdnsRuleSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const existing = await db.select().from(ddnsRules).where(eq(ddnsRules.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定 DDNS 规则' }, 404)
  }

  const patch = parsed.data
  const targetProviderId = patch.providerId ?? existing[0].providerId
  const providerRows = await db
    .select({ type: dnsProviders.type })
    .from(dnsProviders)
    .where(eq(dnsProviders.id, targetProviderId))
    .limit(1)
  const isCloudflare = providerRows[0]?.type === 'cloudflare'
  const effectiveProxied = isCloudflare
    ? patch.proxied
    : patch.proxied !== undefined || patch.providerId !== undefined
      ? false
      : undefined

  await db
    .update(ddnsRules)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.providerId !== undefined ? { providerId: patch.providerId } : {}),
      ...(patch.domain !== undefined ? { domain: patch.domain } : {}),
      ...(patch.subdomain !== undefined ? { subdomain: patch.subdomain || '@' } : {}),
      ...(patch.recordType !== undefined ? { recordType: patch.recordType } : {}),
      ...(patch.ipSource !== undefined ? { ipSource: patch.ipSource } : {}),
      ...(patch.interfaceName !== undefined ? { interfaceName: patch.interfaceName } : {}),
      ...(patch.ttl !== undefined ? { ttl: patch.ttl } : {}),
      ...(effectiveProxied !== undefined ? { proxied: effectiveProxied } : {}),
      ...(patch.intervalSec !== undefined ? { intervalSec: patch.intervalSec } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(ddnsRules.id, id))

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'ddns.update',
    targetType: 'ddns_rule',
    targetId: id,
    detail: `更新 DDNS 规则: ${patch.name ?? existing[0].name}`,
  })

  const items = await listDdnsRules()
  return c.json({ item: items.find((i) => i.id === id) })
})

ddnsRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const deleteRemote = c.req.query('deleteRemote') !== 'false'

  const result = await deleteDdnsRuleWithRemote(id, { deleteRemote })
  if (!result) {
    return c.json({ error: '未找到指定 DDNS 规则' }, 404)
  }

  const remoteSummary = !deleteRemote
    ? '（保留远端 DNS 记录）'
    : result.skippedShared
      ? '（存在同记录的其他规则，已跳过删除远端 DNS 记录）'
      : result.remoteDeleted
        ? `（已同步删除远端 ${result.deletedCount} 条 ${result.rule.recordType} 记录）`
        : `（远端 DNS 记录删除失败: ${result.remoteError}）`

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'ddns.delete',
    targetType: 'ddns_rule',
    targetId: id,
    detail: `删除 DDNS 规则: ${result.rule.name} (${result.fqdn})${remoteSummary}`,
  })

  return c.json({
    ok: true,
    remoteDeleted: result.remoteDeleted,
    deletedCount: result.deletedCount,
    skippedShared: result.skippedShared,
    remoteError: result.remoteError,
  })
})

ddnsRoutes.post('/:id/sync', async (c) => {
  const id = c.req.param('id')
  try {
    const result = await syncDdnsRule(id, { force: true })
    return c.json({ result }, result.status === 'error' ? 500 : 200)
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 404)
  }
})

ddnsRoutes.get('/:id/logs', async (c) => {
  const id = c.req.param('id')
  const logs = await listDdnsLogsForRule(id, 50)
  return c.json({ items: logs })
})
