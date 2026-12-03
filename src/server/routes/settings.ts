import { Hono } from 'hono'
import { UpdateGlobalSettingsSchema } from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import {
  getGlobalSettings,
  recordAuditLog,
  saveGlobalSettings,
  toPublicGlobalSettingsDTO,
} from '@/server/db'
import { validateCaddyAdminUrl } from '@/server/security'
import { syncCaddyConfig } from '@/server/services/caddy.service'

export const settingsRoutes = new Hono<AuthEnv>()
settingsRoutes.use('*', requireAuth)

settingsRoutes.get('/', async (c) => {
  const settings = await getGlobalSettings()
  return c.json({ settings: toPublicGlobalSettingsDTO(settings) })
})

settingsRoutes.put('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = UpdateGlobalSettingsSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const patch = { ...parsed.data }
  if (patch.caddyAdminUrl !== undefined) {
    try {
      patch.caddyAdminUrl = validateCaddyAdminUrl(patch.caddyAdminUrl)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Caddy Admin URL 不合法' }, 400)
    }
  }

  const updated = await saveGlobalSettings(patch)
  const sync = await syncCaddyConfig()

  const user = c.get('user')
  await recordAuditLog({
    actor: user.username,
    action: 'settings.update',
    targetType: 'settings',
    detail: `更新全局设置 (HTTP:${updated.defaultHttpPort}, HTTPS:${updated.defaultHttpsPort}, CA:${updated.acmeDefaultCa})`,
  })

  return c.json({
    settings: toPublicGlobalSettingsDTO(updated),
    caddySync: { ok: sync.ok, error: sync.error, warnings: sync.build.warnings },
  })
})
