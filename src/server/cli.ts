import crypto from 'node:crypto'
import readline from 'node:readline'
import { hashPassword } from 'better-auth/crypto'
import { and, count, eq } from 'drizzle-orm'
import { getConfig } from './config'
import {
  account,
  certificates,
  closeDb,
  ddnsRules,
  dnsProviders,
  getDb,
  proxyHosts,
  recordAuditLog,
  session,
  user,
} from './db'
import { getAppVersion } from './services/update.service'

const CLI_COMMANDS = new Set([
  'help',
  '--help',
  '-h',
  'version',
  '--version',
  '-v',
  'user-info',
  'reset-password',
  'reset-username',
  'status-summary',
])

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,40}$/

export function isCliInvocation(argv: string[] = process.argv.slice(2)): boolean {
  if (argv.length === 0) return false
  return CLI_COMMANDS.has(argv[0])
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
}

async function promptLine(prompt: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      rl.close()
      resolve(answer.trim())
    })
  })
}

export function generateStrongPassword(length = 16): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*'
  const bytes = crypto.randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length]
  }
  return out
}

export interface CliResult {
  exitCode: number
  stdout: string
  stderr: string
}

export async function executeCliCommand(
  argv: string[],
  options: { stdinValue?: string } = {},
): Promise<CliResult> {
  const [cmd, ...rest] = argv
  const out: string[] = []
  const err: string[] = []
  const log = (line = '') => out.push(line)
  const fail = (msg: string, code = 1): CliResult => {
    err.push(msg)
    return { exitCode: code, stdout: out.join('\n'), stderr: err.join('\n') }
  }

  try {
    switch (cmd) {
      case 'version':
      case '--version':
      case '-v': {
        log(`CaddyDeck v${getAppVersion()}`)
        return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
      }

      case 'help':
      case '--help':
      case '-h': {
        log(`CaddyDeck v${getAppVersion()} 内置管理子命令`)
        log('')
        log('用法:')
        log('  caddydeck                      打开交互式管理菜单 (Linux systemd 环境)')
        log('  caddydeck status               查看面板与 Caddy 运行状态')
        log('  caddydeck user-info            查看管理员账号与面板访问信息')
        log('  caddydeck reset-password       重置管理员密码 (可附加 --random 生成强密码或 --stdin 从管道读取)')
        log('  caddydeck reset-username <名>  修改管理员用户名')
        log('  caddydeck version              查看当前版本')
        return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
      }

      case 'user-info': {
        const db = getDb()
        const cfg = getConfig()
        const users = await db.select().from(user).limit(5)
        if (users.length === 0) {
          log('初始化状态: 未初始化（请访问面板 Web 页面完成首次管理员创建）')
          log(`监听端口:   ${cfg.port}`)
          log(`数据目录:   ${cfg.dataDir}`)
          return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
        }
        const admin = users[0]
        const [{ activeSessions }] = await db
          .select({ activeSessions: count() })
          .from(session)
          .where(eq(session.userId, admin.id))

        log(`管理员用户名: ${admin.username || admin.name}`)
        log(`管理员邮箱:   ${admin.email}`)
        log(`角色:         ${admin.role}`)
        log(`活跃会话数:   ${activeSessions}`)
        log(`监听端口:     ${cfg.port}`)
        log(`数据目录:     ${cfg.dataDir}`)
        return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
      }

      case 'status-summary': {
        const db = getDb()
        const cfg = getConfig()
        const [
          [{ usersTotal }],
          [{ proxiesTotal }],
          [{ ddnsTotal }],
          [{ certsTotal }],
          [{ providersTotal }],
        ] = await Promise.all([
          db.select({ usersTotal: count() }).from(user),
          db.select({ proxiesTotal: count() }).from(proxyHosts),
          db.select({ ddnsTotal: count() }).from(ddnsRules),
          db.select({ certsTotal: count() }).from(certificates),
          db.select({ providersTotal: count() }).from(dnsProviders),
        ])
        log(`版本:         v${getAppVersion()}`)
        log(`初始化状态:   ${usersTotal > 0 ? '已初始化' : '未初始化'}`)
        log(`数据目录:     ${cfg.dataDir}`)
        log(
          `业务统计:     反代站点 ${proxiesTotal} | DDNS 规则 ${ddnsTotal} | SSL 证书 ${certsTotal} | DNS 凭据 ${providersTotal}`,
        )
        return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
      }

      case 'reset-password': {
        const db = getDb()
        const users = await db.select().from(user).limit(1)
        if (users.length === 0) {
          return fail('系统尚未初始化，暂无管理员账号可重置密码')
        }
        const admin = users[0]

        const useRandom = rest.includes('--random')
        const useStdin = rest.includes('--stdin')
        let newPassword = ''
        let generated = false

        if (useRandom) {
          newPassword = generateStrongPassword(16)
          generated = true
        } else if (options.stdinValue !== undefined) {
          newPassword = options.stdinValue
        } else if (useStdin || !process.stdin.isTTY) {
          newPassword = await readStdinText()
        } else {
          const argPass = rest.find((a) => !a.startsWith('-'))
          if (argPass) {
            newPassword = argPass
          } else {
            newPassword = await promptLine('请输入新的管理员密码 (至少 8 位，留空自动生成强密码): ')
            if (!newPassword) {
              newPassword = generateStrongPassword(16)
              generated = true
            }
          }
        }

        if (newPassword.length < 8 || newPassword.length > 128) {
          return fail('密码长度必须在 8 到 128 个字符之间')
        }

        const hashed = await hashPassword(newPassword)
        const now = new Date()

        const existingCred = await db
          .select({ id: account.id })
          .from(account)
          .where(and(eq(account.userId, admin.id), eq(account.providerId, 'credential')))
          .limit(1)

        if (existingCred.length > 0) {
          await db
            .update(account)
            .set({ password: hashed, updatedAt: now })
            .where(eq(account.id, existingCred[0].id))
        } else {
          await db.insert(account).values({
            id: crypto.randomBytes(16).toString('hex'),
            accountId: admin.id,
            providerId: 'credential',
            userId: admin.id,
            password: hashed,
            createdAt: now,
            updatedAt: now,
          })
        }

        // Revoke all existing sessions so old tokens cannot remain active
        await db.delete(session).where(eq(session.userId, admin.id))

        await recordAuditLog({
          actor: 'cli',
          action: 'auth.cli_reset_password',
          targetType: 'user',
          targetId: admin.id,
          detail: `通过 CLI 重置了管理员 ${admin.username || admin.name} 的密码并吊销所有会话`,
        })

        log(`管理员密码重置成功 (${admin.username || admin.name})，所有历史登录会话已失效。`)
        if (generated) {
          log(`新随机强密码: ${newPassword}`)
        }
        return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
      }

      case 'reset-username': {
        const db = getDb()
        const users = await db.select().from(user).limit(1)
        if (users.length === 0) {
          return fail('系统尚未初始化，暂无管理员账号')
        }
        const admin = users[0]

        let nextUsername = rest.find((a) => !a.startsWith('-'))?.trim() || ''
        if (!nextUsername && options.stdinValue !== undefined) {
          nextUsername = options.stdinValue.trim()
        } else if (!nextUsername && !process.stdin.isTTY) {
          nextUsername = (await readStdinText()).trim()
        } else if (!nextUsername) {
          nextUsername = await promptLine('请输入新的管理员用户名 (3-40位字母/数字/._-): ')
        }

        if (!USERNAME_RE.test(nextUsername)) {
          return fail('用户名格式无效（需为 3-40 位字母、数字、下划线、点或连字符）')
        }

        const oldUsername = admin.username || admin.name
        await db
          .update(user)
          .set({
            username: nextUsername.toLowerCase(),
            displayUsername: nextUsername,
            name: nextUsername,
            updatedAt: new Date(),
          })
          .where(eq(user.id, admin.id))

        await recordAuditLog({
          actor: 'cli',
          action: 'auth.cli_reset_username',
          targetType: 'user',
          targetId: admin.id,
          detail: `通过 CLI 将管理员用户名由 ${oldUsername} 修改为 ${nextUsername}`,
        })

        log(`管理员用户名已修改: ${oldUsername} -> ${nextUsername}`)
        return { exitCode: 0, stdout: out.join('\n'), stderr: '' }
      }

      default:
        return fail(`未知子命令: ${cmd}（请运行 help 查看支持的命令）`)
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

export async function runCliAndExit(argv: string[] = process.argv.slice(2)): Promise<never> {
  const res = await executeCliCommand(argv)
  closeDb()
  if (res.stdout) process.stdout.write(`${res.stdout}\n`)
  if (res.stderr) process.stderr.write(`错误: ${res.stderr}\n`)
  process.exit(res.exitCode)
}
