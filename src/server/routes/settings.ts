import { Hono } from 'hono'
import { GlobalSettingsSchema } from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import { getGlobalSettings, recordAuditLog, saveGlobalSettings } from '@/server/db'
import { syncCaddyConfig } from '@/server/services/caddy.service'

export const settingsRoutes = new Hono<AuthEnv>()
settingsRoutes.use('*', requireAuth)

settingsRoutes.get('/', async (c) => {
  const settings = await getGlobalSettings()
  return c.json({ settings })
})

settingsRoutes.put('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = GlobalSettingsSchema.partial().safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const updated = await saveGlobalSettings(parsed.data)
  const sync = await syncCaddyConfig()

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'settings.update',
    targetType: 'settings',
    detail: `更新全局设置 (HTTP:${updated.defaultHttpPort}, HTTPS:${updated.defaultHttpsPort}, CA:${updated.acmeDefaultCa})`,
  })

  return c.json({
    settings: updated,
    caddySync: { ok: sync.ok, error: sync.error, warnings: sync.build.warnings },
  })
})
