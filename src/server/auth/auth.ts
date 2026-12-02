import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { username } from 'better-auth/plugins'
import { getConfig } from '@/server/config'
import { account, getDb, session, user, verification } from '@/server/db'
import { getMasterSecret } from '@/server/db/crypto'

function createBetterAuthInstance() {
  const cfg = getConfig()
  const db = getDb()
  const secret = getMasterSecret().toString('hex')
  const explicitTrusted = (process.env.TRUSTED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  return betterAuth({
    secret,
    basePath: '/api/auth',
    baseURL: process.env.BETTER_AUTH_URL || `http://127.0.0.1:${cfg.port}`,
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: {
        user,
        session,
        account,
        verification,
      },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'admin',
          input: false,
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    rateLimit: {
      enabled: process.env.VITEST !== 'true',
      window: 60,
      max: 20,
    },
    advanced: {
      useSecureCookies: cfg.cookieSecure,
    },
    trustedOrigins: (request) => {
      const origins = new Set<string>([
        `http://127.0.0.1:${cfg.port}`,
        `http://localhost:${cfg.port}`,
        ...explicitTrusted,
      ])
      if (request) {
        const origin = request.headers.get('origin')
        const host = request.headers.get('x-forwarded-host') || request.headers.get('host')
        if (origin && host) {
          try {
            const parsedOrigin = new URL(origin)
            // Allow same-host origins automatically so self-hosted LAN IP / custom domain works out of the box
            if (parsedOrigin.host.toLowerCase() === host.toLowerCase()) {
              origins.add(parsedOrigin.origin)
            }
          } catch {
            // ignore malformed origin
          }
        }
      }
      return Array.from(origins)
    },
    plugins: [
      username({
        minUsernameLength: 3,
        maxUsernameLength: 40,
      }),
    ],
  })
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuthInstance>

let authInstance: BetterAuthInstance | null = null

export function getAuth(): BetterAuthInstance {
  if (!authInstance) {
    authInstance = createBetterAuthInstance()
  }
  return authInstance
}

export function resetAuthForTests(): void {
  authInstance = null
}
