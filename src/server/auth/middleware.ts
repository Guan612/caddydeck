import type { Context, MiddlewareHandler } from 'hono'
import { getAuth } from './auth'

export interface AuthenticatedUser {
  userId: string
  username: string
  email: string
  role: string
}

export type AuthEnv = {
  Variables: {
    user: AuthenticatedUser
  }
}

export async function extractSessionFromContext(c: Context): Promise<AuthenticatedUser | null> {
  try {
    const auth = getAuth()
    const result = await auth.api.getSession({
      headers: c.req.raw.headers,
    })
    if (!result?.user || !result?.session) return null
    const u = result.user as {
      id: string
      name: string
      email: string
      username?: string | null
      role?: string | null
    }
    return {
      userId: u.id,
      username: u.username || u.name || u.email,
      email: u.email,
      role: u.role || 'admin',
    }
  } catch {
    return null
  }
}

export const requireAuth: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const sessionUser = await extractSessionFromContext(c)
  if (!sessionUser) {
    return c.json({ error: '未登录或会话已过期，请重新登录' }, 401)
  }
  c.set('user', sessionUser)
  await next()
}
