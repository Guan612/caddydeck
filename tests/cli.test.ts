import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { resetAuthForTests } from '@/server/auth/auth'
import { executeCliCommand, isCliInvocation } from '@/server/cli'
import { resetConfigForTests } from '@/server/config'
import { auditLogs, closeDb, getDb } from '@/server/db'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpd-cli-'))

resetConfigForTests({
  port: 9761,
  dataDir: tmpDir,
  dbPath: path.join(tmpDir, 'cli.sqlite'),
  certsDir: path.join(tmpDir, 'certs'),
  caddyCertsDir: path.join(tmpDir, 'certs'),
  acmeDir: path.join(tmpDir, 'acme'),
  secretKeyPath: path.join(tmpDir, '.secret.key'),
  caddyAdminUrl: 'http://127.0.0.1:20199',
  trustProxy: false,
  allowRemoteCaddyAdmin: false,
  setupToken: '',
})
resetAuthForTests()

const { createHonoApp } = await import('@/server/app')
const app = createHonoApp()

afterAll(() => {
  resetAuthForTests()
  closeDb()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

async function apiPost(url: string, body: unknown, cookie?: string) {
  const headers: Record<string, string> = {
    Host: '127.0.0.1:9761',
    Origin: 'http://127.0.0.1:9761',
    'Content-Type': 'application/json',
  }
  if (cookie) headers.Cookie = cookie
  return app.request(`http://127.0.0.1:9761${url}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

describe('Built-in CaddyDeck CLI subcommands', () => {
  let oldCookie = ''

  it('detects CLI invocations accurately', () => {
    expect(isCliInvocation([])).toBe(false)
    expect(isCliInvocation(['unknown-flag'])).toBe(false)
    expect(isCliInvocation(['version'])).toBe(true)
    expect(isCliInvocation(['reset-password', '--random'])).toBe(true)
    expect(isCliInvocation(['user-info'])).toBe(true)
    expect(isCliInvocation(['status-summary'])).toBe(true)
  })

  it('prints version and help without touching database', async () => {
    const ver = await executeCliCommand(['version'])
    expect(ver.exitCode).toBe(0)
    expect(ver.stdout).toMatch(/^CaddyDeck v\d+\.\d+\.\d+/)

    const help = await executeCliCommand(['help'])
    expect(help.exitCode).toBe(0)
    expect(help.stdout).toContain('reset-password')
  })

  it('handles uninitialized state gracefully', async () => {
    const info = await executeCliCommand(['user-info'])
    expect(info.exitCode).toBe(0)
    expect(info.stdout).toContain('未初始化')

    const resetFail = await executeCliCommand(['reset-password', '--random'])
    expect(resetFail.exitCode).toBe(1)
    expect(resetFail.stderr).toContain('尚未初始化')
  })

  it('resets admin password via CLI, revokes old sessions, and allows Better Auth login with new password', async () => {
    const setupRes = await apiPost('/api/auth/setup', {
      username: 'cliadmin',
      password: 'initialPassword123',
      acmeEmail: 'cli@example.com',
    })
    expect(setupRes.status).toBe(201)
    oldCookie = (setupRes.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(';')[0])
      .join('; ')

    const info = await executeCliCommand(['user-info'])
    expect(info.exitCode).toBe(0)
    expect(info.stdout).toContain('cliadmin')
    expect(info.stdout).toContain('活跃会话数:   1')

    // Reject too-short password
    const shortRes = await executeCliCommand(['reset-password', '--stdin'], {
      stdinValue: '123',
    })
    expect(shortRes.exitCode).toBe(1)

    // Reset to a valid new password via stdin
    const resetRes = await executeCliCommand(['reset-password', '--stdin'], {
      stdinValue: 'NewSecurePass!2026',
    })
    expect(resetRes.exitCode).toBe(0)
    expect(resetRes.stdout).toContain('密码重置成功')

    // Old session must be revoked
    const meRes = await app.request('http://127.0.0.1:9761/api/auth/me', {
      headers: { Host: '127.0.0.1:9761', Cookie: oldCookie },
    })
    const meData = await meRes.json()
    expect(meData.authenticated).toBe(false)

    // Old password rejected, new password accepted by Better Auth
    const oldLogin = await apiPost('/api/auth/sign-in/username', {
      username: 'cliadmin',
      password: 'initialPassword123',
    })
    expect(oldLogin.status).toBe(401)

    const newLogin = await apiPost('/api/auth/sign-in/username', {
      username: 'cliadmin',
      password: 'NewSecurePass!2026',
    })
    expect(newLogin.status).toBe(200)
  })

  it('generates strong random password and resets username via CLI', async () => {
    const randRes = await executeCliCommand(['reset-password', '--random'])
    expect(randRes.exitCode).toBe(0)
    const match = randRes.stdout.match(/新随机强密码:\s+(\S+)/)
    expect(match).not.toBeNull()
    const randomPass = match![1]
    expect(randomPass.length).toBe(16)

    // Reject invalid username
    const badUser = await executeCliCommand(['reset-username', 'a!'])
    expect(badUser.exitCode).toBe(1)

    // Rename username
    const renameRes = await executeCliCommand(['reset-username', 'newrootadmin'])
    expect(renameRes.exitCode).toBe(0)
    expect(renameRes.stdout).toContain('newrootadmin')

    // Verify login works with both renamed username and random password
    const loginRes = await apiPost('/api/auth/sign-in/username', {
      username: 'newrootadmin',
      password: randomPass,
    })
    expect(loginRes.status).toBe(200)

    const summary = await executeCliCommand(['status-summary'])
    expect(summary.exitCode).toBe(0)
    expect(summary.stdout).toContain('已初始化')

    const logs = await getDb().select().from(auditLogs)
    const actions = logs.map((l) => l.action)
    expect(actions).toContain('auth.cli_reset_password')
    expect(actions).toContain('auth.cli_reset_username')
  })
})
