import { desc } from 'drizzle-orm'
import { Hono } from 'hono'
import { formatFqdn } from '@/lib/format'
import { ApplyUpdateSchema, type DashboardOverviewDTO } from '@/lib/schemas'
import { requireAuth, type AuthEnv } from '@/server/auth/middleware'
import {
  auditLogs,
  certLogs,
  certificates,
  ddnsLogs,
  ddnsRules,
  dnsProviders,
  getDb,
  proxyHosts,
  recordAuditLog,
} from '@/server/db'
import { listCertificates } from '@/server/services/acme.service'
import { getCaddyStatus } from '@/server/services/caddy.service'
import {
  getCachedPublicIp,
  listNetworkInterfaces,
  refreshPublicIpSnapshot,
} from '@/server/services/ip-detector'
import { checkForUpdate, performSelfUpdate } from '@/server/services/update.service'

export const dashboardRoutes = new Hono<AuthEnv>()
dashboardRoutes.use('*', requireAuth)

dashboardRoutes.get('/overview', async (c) => {
  const db = getDb()
  const [
    caddy,
    proxies,
    rules,
    certs,
    providers,
    recentDdns,
    recentCerts,
    recentAudits,
  ] = await Promise.all([
    getCaddyStatus(),
    db.select().from(proxyHosts),
    db.select().from(ddnsRules),
    listCertificates(),
    db.select({ id: dnsProviders.id }).from(dnsProviders),
    db.select().from(ddnsLogs).orderBy(desc(ddnsLogs.createdAt)).limit(10),
    db.select().from(certLogs).orderBy(desc(certLogs.createdAt)).limit(10),
    db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
  ])

  const ruleMap = new Map(rules.map((r) => [r.id, formatFqdn(r.domain, r.subdomain)]))
  const certMap = new Map(certs.map((cert) => [cert.id, cert.name]))

  const alerts: DashboardOverviewDTO['alerts'] = []

  if (!caddy.connected) {
    alerts.push({
      level: 'warning',
      category: 'caddy',
      title: 'Caddy Admin API 未连接',
      detail: `无法访问 ${caddy.adminUrl}。请确认 Caddy 已启动并监听 Admin API。`,
    })
  }

  for (const cert of certs) {
    if (cert.status === 'error') {
      alerts.push({
        level: 'error',
        category: 'cert',
        title: `证书签发/续签异常: ${cert.name}`,
        detail: cert.lastError || '请查看证书日志并重试',
      })
    } else if (cert.status === 'expiring' || (cert.daysRemaining !== null && cert.daysRemaining <= cert.renewBeforeDays)) {
      alerts.push({
        level: 'warning',
        category: 'cert',
        title: `证书即将过期: ${cert.name}`,
        detail: `剩余 ${cert.daysRemaining ?? 0} 天 (${cert.domains.join(', ')})`,
      })
    }
  }

  for (const rule of rules) {
    if (rule.enabled && rule.lastStatus === 'error') {
      alerts.push({
        level: 'error',
        category: 'ddns',
        title: `DDNS 同步失败: ${formatFqdn(rule.domain, rule.subdomain)}`,
        detail: rule.lastError || '同步出错，请检查 DNS 服务商凭据与网络',
      })
    }
  }

  const ipSnapshot = getCachedPublicIp()
  if (ipSnapshot.mismatch) {
    alerts.push({
      level: 'warning',
      category: 'ddns',
      title: '公网 IP 探测结果不一致（疑似代理/多线路出口）',
      detail: `${ipSnapshot.mismatchDetail ?? ''} —— 各探测源返回了不同地址，「公网 API 探测」得到的可能是代理节点而非本机真实出口 IP，建议将相关 DDNS 规则的 IP 来源改为「本机网卡」。`,
    })
  }

  const overview: DashboardOverviewDTO = {
    caddy,
    publicIp: ipSnapshot,
    stats: {
      proxiesTotal: proxies.length,
      proxiesEnabled: proxies.filter((p) => p.enabled).length,
      ddnsTotal: rules.length,
      ddnsHealthy: rules.filter((r) => r.lastStatus === 'ok').length,
      ddnsError: rules.filter((r) => r.lastStatus === 'error').length,
      certsTotal: certs.length,
      certsActive: certs.filter((cert) => cert.status === 'active').length,
      certsExpiring: certs.filter((cert) => cert.status === 'expiring').length,
      certsError: certs.filter((cert) => cert.status === 'error').length,
      providersTotal: providers.length,
    },
    alerts,
    recentDdnsLogs: recentDdns.map((l) => ({
      ...l,
      fqdn: ruleMap.get(l.ruleId) ?? l.ruleId,
    })),
    recentCertLogs: recentCerts.map((l) => ({
      ...l,
      certName: certMap.get(l.certificateId) ?? l.certificateId,
    })),
    recentAuditLogs: recentAudits,
  }

  return c.json(overview)
})

dashboardRoutes.get('/system/interfaces', (c) => {
  return c.json({ items: listNetworkInterfaces() })
})

dashboardRoutes.post('/system/refresh-ip', async (c) => {
  const snapshot = await refreshPublicIpSnapshot(true)
  return c.json({ publicIp: snapshot })
})

dashboardRoutes.get('/audit-logs', async (c) => {
  const db = getDb()
  const items = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(100)
  return c.json({ items })
})

dashboardRoutes.get('/system/update', async (c) => {
  const force = c.req.query('force') === 'true'
  const info = await checkForUpdate({ force })
  return c.json(info)
})

dashboardRoutes.post('/system/update/apply', async (c) => {
  const rawBody = await c.req.json().catch(() => ({}))
  const parsed = ApplyUpdateSchema.safeParse(rawBody)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数校验失败' }, 400)
  }
  try {
    const res = await performSelfUpdate({ ghProxy: parsed.data.ghProxy })
    const user = c.get('user')
    await recordAuditLog({
      actor: user.username,
      action: 'system.update',
      targetType: 'system',
      detail: `执行一键在线升级至 v${res.version}，即将重启服务`,
    })
    return c.json({ ok: true, ...res })
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
  }
})
