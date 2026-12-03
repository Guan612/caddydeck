import { count } from 'drizzle-orm'
import { Hono } from 'hono'
import { ChangePasswordSchema, SetupAdminSchema } from '@/lib/schemas'
import { getAuth } from '@/server/auth/auth'
import { extractSessionFromContext, requireAuth, type AuthEnv } from '@/server/auth/middleware'
import { getConfig } from '@/server/config'
import { getDb, recordAuditLog, saveGlobalSettings, user } from '@/server/db'
import { constantTimeStringEqual, createIpRateLimiter } from '@/server/security'

export const authRoutes = new Hono<AuthEnv>()

const loginRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  max: 15,
  keyPrefix: 'auth-signin',
})

export function resetAuthRateLimitForTests(): void {
  loginRateLimiter.reset()
}

let setupInProgress = false

// Apply real-TCP-IP rate limiting to sign-in endpoints (immune to X-Forwarded-For spoofing)
authRoutes.use('/sign-in/*', async (c, next) => {
  if (process.env.VITEST === 'true' && c.req.header('x-test-enable-rate-limit') !== 'true') {
    await next()
    return
  }
  return loginRateLimiter.middleware(c, next)
})

// Dashboard-specific status endpoint returning initialized + current Better Auth session
authRoutes.get('/me', async (c) => {
  const db = getDb()
  const [{ total }] = await db.select({ total: count() }).from(user)
  const initialized = total > 0
  const sessionUser = await extractSessionFromContext(c)

  if (!sessionUser) {
    return c.json({
      initialized,
      authenticated: false,
      user: null,
    })
  }

  return c.json({
    initialized,
    authenticated: true,
    user: {
      id: sessionUser.userId,
      username: sessionUser.username,
      role: sessionUser.role,
    },
  })
})

// First-run single-admin setup wizard backed by Better Auth signUpEmail (guarded against TOCTOU races)
authRoutes.post('/setup', async (c) => {
  if (setupInProgress) {
    return c.json({ error: '正在执行系统初始化，请勿重复提交' }, 409)
  }

  const db = getDb()
  const [{ total }] = await db.select({ total: count() }).from(user)
  if (total > 0) {
    return c.json({ error: '系统已完成初始化，禁止重复创建初始管理员' }, 409)
  }

  const body = await c.req.json().catch(() => null)
  const parsed = SetupAdminSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const cfg = getConfig()
  if (cfg.setupToken) {
    const providedToken = (parsed.data.setupToken || c.req.header('x-setup-token') || '').trim()
    if (!providedToken || !constantTimeStringEqual(providedToken, cfg.setupToken)) {
      return c.json({ error: '初始化令牌 (SETUP_TOKEN) 无效或缺失' }, 403)
    }
  }

  setupInProgress = true
  try {
    const [{ total: recheckTotal }] = await db.select({ total: count() }).from(user)
    if (recheckTotal > 0) {
      return c.json({ error: '系统已完成初始化，禁止重复创建初始管理员' }, 409)
    }

    const { username, password, acmeEmail, defaultHttpPort, defaultHttpsPort } = parsed.data
    const email =
      acmeEmail && acmeEmail.trim().length > 0 ? acmeEmail.trim() : `${username}@dashboard.local`

    const auth = getAuth()
    const signUpResp = await auth.api.signUpEmail({
      body: {
        name: username,
        username,
        email,
        password,
      },
      headers: c.req.raw.headers,
      asResponse: true,
    })

    if (!signUpResp.ok) {
      const errBody = (await signUpResp.json().catch(() => null)) as { message?: string } | null
      return c.json({ error: errBody?.message || '初始化管理员失败' }, signUpResp.status as 400)
    }

    const created = (await signUpResp.json()) as {
      user: { id: string; username?: string; name: string; role?: string }
    }

    const settingsPatch: Record<string, unknown> = {}
    if (acmeEmail !== undefined) settingsPatch.acmeEmail = acmeEmail
    if (defaultHttpPort !== undefined) settingsPatch.defaultHttpPort = defaultHttpPort
    if (defaultHttpsPort !== undefined) settingsPatch.defaultHttpsPort = defaultHttpsPort
    if (Object.keys(settingsPatch).length > 0) {
      await saveGlobalSettings(settingsPatch)
    }

    await recordAuditLog({
      actor: username,
      action: 'auth.setup',
      targetType: 'user',
      targetId: created.user.id,
      detail: `初始化管理员账号 ${username} (Better Auth)`,
    })

    // Forward Better Auth session Set-Cookie headers cleanly to the client
    const outHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' })
    const cookies = signUpResp.headers.getSetCookie?.() ?? []
    for (const cookie of cookies) {
      outHeaders.append('Set-Cookie', cookie)
    }

    return new Response(
      JSON.stringify({
        initialized: true,
        authenticated: true,
        user: {
          id: created.user.id,
          username: created.user.username || created.user.name,
          role: created.user.role || 'admin',
        },
      }),
      { status: 201, headers: outHeaders },
    )
  } finally {
    setupInProgress = false
  }
})

// Audit-logged password change wrapper using Better Auth's native changePassword API
authRoutes.post('/change-password', requireAuth, async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = ChangePasswordSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }

  const sessionUser = c.get('user')
  try {
    const auth = getAuth()
    await auth.api.changePassword({
      body: {
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
        revokeOtherSessions: true,
      },
      headers: c.req.raw.headers,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : '当前密码不正确或修改失败'
    return c.json({ error: msg }, 400)
  }

  await recordAuditLog({
    actor: sessionUser.username,
    action: 'auth.change_password',
    targetType: 'user',
    targetId: sessionUser.userId,
    detail: '修改了管理员密码并吊销了其他设备会话',
  })

  return c.json({ ok: true })
})

// Always disable public Better Auth sign-up endpoints; initialization must go through /api/auth/setup
authRoutes.all('/sign-up/*', (c) => {
  return c.json({ error: '公开注册接口已禁用，请通过初始化向导完成管理员配置' }, 403)
})

// Delegate all standard Better Auth routes (/sign-in/username, /sign-in/email, /sign-out, /get-session, /list-sessions, ...)
authRoutes.all('/*', async (c) => {
  const auth = getAuth()
  return auth.handler(c.req.raw)
})
