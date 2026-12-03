import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { username } from 'better-auth/plugins'
import { getConfig } from '@/server/config'
import { account, getDb, session, user, verification } from '@/server/db'
import { getAuthSecret } from '@/server/db/crypto'
import { resolveExpectedRequestOrigin } from '@/server/security'

function createBetterAuthInstance() {
  const cfg = getConfig()
  const db = getDb()
  const secret = getAuthSecret()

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
    // Rate limiting is enforced in Hono using real TCP socket IP (immune to X-Forwarded-For spoofing)
    rateLimit: {
      enabled: false,
    },
    advanced: {
      useSecureCookies: cfg.cookieSecure,
      ipAddress: {
        ipAddressHeaders: cfg.trustProxy ? ['x-forwarded-for', 'x-real-ip'] : [],
      },
    },
    trustedOrigins: (request) => {
      const origins = new Set<string>([
        `http://127.0.0.1:${cfg.port}`,
        `http://localhost:${cfg.port}`,
        ...cfg.trustedOrigins,
      ])
      if (request) {
        const expected = resolveExpectedRequestOrigin(request)
        if (expected) {
          origins.add(expected)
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
