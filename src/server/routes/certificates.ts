import fs from 'node:fs'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import {
  CreateCertificateSchema,
  UpdateCertificateSchema,
  UploadCertificateSchema,
} from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import {
  certificates,
  dnsProviders,
  getDb,
  newId,
  nowIso,
  recordAuditLog,
} from '@/server/db'
import {
  issueOrRenewCertificate,
  listCertLogs,
  listCertificates,
  mapCertificateToDTO,
  removeCertFiles,
  uploadManualCertificate,
} from '@/server/services/acme.service'
import { syncCaddyConfig } from '@/server/services/caddy.service'

export const certificateRoutes = new Hono<AuthEnv>()
certificateRoutes.use('*', requireAuth)

certificateRoutes.get('/', async (c) => {
  const items = await listCertificates()
  return c.json({ items })
})

certificateRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = CreateCertificateSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  if (parsed.data.providerId) {
    const exists = await db
      .select({ id: dnsProviders.id })
      .from(dnsProviders)
      .where(eq(dnsProviders.id, parsed.data.providerId))
      .limit(1)
    if (exists.length === 0) {
      return c.json({ error: '所选 DNS 服务商凭据不存在' }, 400)
    }
  }

  const id = newId('cert')
  const now = nowIso()
  await db.insert(certificates).values({
    id,
    name: parsed.data.name,
    domains: parsed.data.domains,
    challengeType: parsed.data.challengeType,
    providerId: parsed.data.providerId ?? null,
    caProvider: parsed.data.caProvider,
    autoRenew: parsed.data.autoRenew,
    renewBeforeDays: parsed.data.renewBeforeDays,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  })

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'cert.create',
    targetType: 'certificate',
    targetId: id,
    detail: `创建证书任务: ${parsed.data.name} (${parsed.data.domains.join(', ')})`,
  })

  if (parsed.data.issueImmediately) {
    try {
      const issued = await issueOrRenewCertificate(id, 'issue')
      return c.json({ item: issued }, 201)
    } catch (err) {
      const row = (await db.select().from(certificates).where(eq(certificates.id, id)))[0]
      return c.json(
        {
          item: mapCertificateToDTO(row),
          error: err instanceof Error ? err.message : String(err),
        },
        201,
      )
    }
  }

  const row = (await db.select().from(certificates).where(eq(certificates.id, id)))[0]
  return c.json({ item: mapCertificateToDTO(row) }, 201)
})

certificateRoutes.post('/upload', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = UploadCertificateSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  try {
    const item = await uploadManualCertificate(parsed.data)
    const user = c.get('user')
    await recordAuditLog({
      actor: user.username,
      action: 'cert.upload',
      targetType: 'certificate',
      targetId: item.id,
      detail: `上传自定义证书: ${item.name} (${item.domains.join(', ')})`,
    })
    return c.json({ item }, 201)
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
  }
})

certificateRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => null)
  const parsed = UpdateCertificateSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const db = getDb()
  const existing = await db.select().from(certificates).where(eq(certificates.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定证书' }, 404)
  }

  const patch = parsed.data
  await db
    .update(certificates)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.autoRenew !== undefined ? { autoRenew: patch.autoRenew } : {}),
      ...(patch.renewBeforeDays !== undefined ? { renewBeforeDays: patch.renewBeforeDays } : {}),
      ...(patch.providerId !== undefined ? { providerId: patch.providerId } : {}),
      ...(patch.caProvider !== undefined ? { caProvider: patch.caProvider } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(certificates.id, id))

  const list = await listCertificates()
  return c.json({ item: list.find((i) => i.id === id) })
})

certificateRoutes.post('/:id/renew', async (c) => {
  const id = c.req.param('id')
  try {
    const item = await issueOrRenewCertificate(id, 'renew')
    const user = c.get('user')
    await recordAuditLog({
      actor: user.username,
      action: 'cert.renew',
      targetType: 'certificate',
      targetId: id,
      detail: `手动续签证书成功: ${item.name}`,
    })
    return c.json({ item })
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})

certificateRoutes.get('/:id/logs', async (c) => {
  const id = c.req.param('id')
  const items = await listCertLogs(id, 50)
  return c.json({ items })
})

certificateRoutes.get('/:id/download', async (c) => {
  const id = c.req.param('id')
  const fileType = c.req.query('type') === 'key' ? 'key' : 'cert'
  const db = getDb()
  const rows = await db.select().from(certificates).where(eq(certificates.id, id)).limit(1)
  if (rows.length === 0) {
    return c.json({ error: '证书不存在' }, 404)
  }

  const targetPath = fileType === 'key' ? rows[0].keyPath : rows[0].certPath
  if (!targetPath || !fs.existsSync(targetPath)) {
    return c.json({ error: '证书文件尚未生成' }, 404)
  }

  const content = fs.readFileSync(targetPath, 'utf8')
  const safeName = rows[0].name.replace(/[^a-zA-Z0-9._-]/g, '_')
  const filename = `${safeName}-${fileType === 'key' ? 'privkey' : 'fullchain'}.pem`

  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-pem-file',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  })
})

certificateRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const db = getDb()
  const existing = await db.select().from(certificates).where(eq(certificates.id, id)).limit(1)
  if (existing.length === 0) {
    return c.json({ error: '未找到指定证书' }, 404)
  }

  await db.delete(certificates).where(eq(certificates.id, id))
  removeCertFiles(id)
  await syncCaddyConfig()

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'cert.delete',
    targetType: 'certificate',
    targetId: id,
    detail: `删除证书: ${existing[0].name}`,
  })

  return c.json({ ok: true })
})
