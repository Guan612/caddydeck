import { and, desc, eq, ne } from 'drizzle-orm'
import { formatFqdn } from '@/lib/format'
import type { DdnsLogDTO, DdnsRuleDTO } from '@/lib/schemas'
import { ddnsLogs, ddnsRules, dnsProviders, getDb, newId, nowIso, type DdnsRuleRecord } from '@/server/db'
import { getDnsProviderAdapterById, type FetchFn } from '@/server/providers/dns'
import { detectPublicIp, probeInterfaceAddress, type PublicIpProbe } from './ip-detector'

const inFlightRules = new Set<string>()
let ddnsTimer: NodeJS.Timeout | null = null

export interface SyncRuleResult {
  ruleId: string
  fqdn: string
  status: 'updated' | 'unchanged' | 'error'
  oldIp: string | null
  newIp: string | null
  message: string
}

export interface SyncRuleOptions {
  force?: boolean
  fetchImpl?: FetchFn
  ipResolver?: (rule: DdnsRuleRecord) => Promise<string | null>
}

function interfaceCandidatesHint(rule: DdnsRuleRecord, candidates: string[] | null): string {
  if (rule.ipSource !== 'interface' || !candidates || candidates.length <= 1) return ''
  return `（网卡 ${rule.interfaceName} 上的候选地址: ${candidates.join(', ')}）`
}

function publicProbeHint(probe: PublicIpProbe | null): string {
  if (!probe?.conflict) return ''
  return `（注意：各探测源结果不一致 ${probe.conflictDetail}，可能经代理/多线路出口）`
}

export function mapDdnsRuleToDTO(
  row: DdnsRuleRecord,
  provider?: { name: string; type: 'cloudflare' | 'aliyun' | 'dnspod' },
): DdnsRuleDTO {
  return {
    id: row.id,
    name: row.name,
    providerId: row.providerId,
    providerName: provider?.name,
    providerType: provider?.type,
    domain: row.domain,
    subdomain: row.subdomain,
    fqdn: formatFqdn(row.domain, row.subdomain),
    recordType: row.recordType,
    ipSource: row.ipSource,
    interfaceName: row.interfaceName,
    ttl: row.ttl,
    proxied: row.proxied,
    intervalSec: row.intervalSec,
    enabled: row.enabled,
    lastIp: row.lastIp,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    lastCheckedAt: row.lastCheckedAt,
    lastUpdatedAt: row.lastUpdatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function listDdnsRules(): Promise<DdnsRuleDTO[]> {
  const db = getDb()
  const [rules, providers] = await Promise.all([
    db.select().from(ddnsRules).orderBy(desc(ddnsRules.createdAt)),
    db.select().from(dnsProviders),
  ])
  const providerMap = new Map(providers.map((p) => [p.id, p]))
  return rules.map((r) => mapDdnsRuleToDTO(r, providerMap.get(r.providerId)))
}

export async function listDdnsLogsForRule(ruleId: string, limit = 50): Promise<DdnsLogDTO[]> {
  const db = getDb()
  return db
    .select()
    .from(ddnsLogs)
    .where(eq(ddnsLogs.ruleId, ruleId))
    .orderBy(desc(ddnsLogs.createdAt))
    .limit(limit)
}

export async function syncDdnsRule(
  ruleId: string,
  options: SyncRuleOptions = {},
): Promise<SyncRuleResult> {
  const db = getDb()
  const rows = await db.select().from(ddnsRules).where(eq(ddnsRules.id, ruleId)).limit(1)
  if (rows.length === 0) {
    throw new Error(`未找到 DDNS 规则 (${ruleId})`)
  }
  const rule = rows[0]
  const fqdn = formatFqdn(rule.domain, rule.subdomain)

  if (inFlightRules.has(ruleId)) {
    return {
      ruleId,
      fqdn,
      status: 'unchanged',
      oldIp: rule.lastIp,
      newIp: rule.lastIp,
      message: '该规则正在同步中，已跳过重复执行',
    }
  }

  inFlightRules.add(ruleId)
  const checkedAt = nowIso()

  try {
    let detectedIp: string | null = null
    let interfaceCandidates: string[] | null = null
    let publicProbe: PublicIpProbe | null = null
    if (options.ipResolver) {
      detectedIp = await options.ipResolver(rule)
    } else if (rule.ipSource === 'interface') {
      if (!rule.interfaceName) {
        throw new Error('规则选择了本机网卡来源，但未指定网卡名称')
      }
      const probe = await probeInterfaceAddress(rule.interfaceName, rule.recordType)
      detectedIp = probe.ip
      interfaceCandidates = probe.candidates
    } else {
      publicProbe = await detectPublicIp(rule.recordType, options.fetchImpl)
      detectedIp = publicProbe.ip
    }

    if (!detectedIp) {
      if (publicProbe?.conflict) {
        throw new Error(
          `公网 ${rule.recordType === 'A' ? 'IPv4' : 'IPv6'} 探测到多个不同的出口 IP：${publicProbe.conflictDetail}。` +
            '当前网络可能存在透明代理或多线路出口，无法确定应该解析的地址，已跳过本次更新（避免将代理节点的 IP 写入解析记录），' +
            '请将规则的 IP 来源改为「本机网卡」或在代理中将探测域名设为直连。',
        )
      }
      throw new Error(
        rule.ipSource === 'interface'
          ? `未在网卡 ${rule.interfaceName} 上检测到有效 ${rule.recordType === 'A' ? 'IPv4' : 'IPv6'} 地址`
          : `公网 ${rule.recordType === 'A' ? 'IPv4' : 'IPv6'} 地址探测失败（所有探测源均无有效公网地址响应），请检查网络连接与代理设置`,
      )
    }

    // Skip remote DNS provider call if IP has not changed and rule was previously healthy
    if (!options.force && rule.lastIp === detectedIp && rule.lastStatus === 'ok') {
      await db
        .update(ddnsRules)
        .set({
          lastCheckedAt: checkedAt,
          lastError: null,
          updatedAt: checkedAt,
        })
        .where(eq(ddnsRules.id, rule.id))

      return {
        ruleId: rule.id,
        fqdn,
        status: 'unchanged',
        oldIp: rule.lastIp,
        newIp: detectedIp,
        message: `IP 未变化 (${detectedIp})，无需更新解析记录${interfaceCandidatesHint(rule, interfaceCandidates)}${publicProbeHint(publicProbe)}`,
      }
    }

    const { adapter } = await getDnsProviderAdapterById(rule.providerId, options.fetchImpl)
    const upsertRes = await adapter.upsertAddressRecord({
      domain: rule.domain,
      subdomain: rule.subdomain,
      type: rule.recordType,
      ip: detectedIp,
      ttl: rule.ttl,
      proxied: rule.proxied,
    })

    const logStatus: 'updated' | 'unchanged' = upsertRes.changed ? 'updated' : 'unchanged'
    const message = upsertRes.changed
      ? `解析记录已更新: ${rule.lastIp ?? '无'} -> ${detectedIp}${interfaceCandidatesHint(rule, interfaceCandidates)}${publicProbeHint(publicProbe)}`
      : `远端解析记录已与当前 IP 一致 (${detectedIp})${interfaceCandidatesHint(rule, interfaceCandidates)}${publicProbeHint(publicProbe)}`

    await db
      .update(ddnsRules)
      .set({
        lastIp: detectedIp,
        lastStatus: 'ok',
        lastError: null,
        lastCheckedAt: checkedAt,
        lastUpdatedAt: upsertRes.changed ? checkedAt : rule.lastUpdatedAt ?? checkedAt,
        updatedAt: checkedAt,
      })
      .where(eq(ddnsRules.id, rule.id))

    if (upsertRes.changed || options.force) {
      await db.insert(ddnsLogs).values({
        id: newId('dlog'),
        ruleId: rule.id,
        oldIp: rule.lastIp,
        newIp: detectedIp,
        status: logStatus,
        message,
        createdAt: checkedAt,
      })
    }

    return {
      ruleId: rule.id,
      fqdn,
      status: logStatus,
      oldIp: rule.lastIp,
      newIp: detectedIp,
      message,
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    await db
      .update(ddnsRules)
      .set({
        lastStatus: 'error',
        lastError: errMsg,
        lastCheckedAt: checkedAt,
        updatedAt: checkedAt,
      })
      .where(eq(ddnsRules.id, rule.id))

    await db.insert(ddnsLogs).values({
      id: newId('dlog'),
      ruleId: rule.id,
      oldIp: rule.lastIp,
      newIp: null,
      status: 'error',
      message: errMsg,
      createdAt: checkedAt,
    })

    return {
      ruleId: rule.id,
      fqdn,
      status: 'error',
      oldIp: rule.lastIp,
      newIp: null,
      message: errMsg,
    }
  } finally {
    inFlightRules.delete(ruleId)
  }
}

export interface DeleteRuleResult {
  rule: DdnsRuleRecord
  fqdn: string
  remoteDeleted: boolean
  deletedCount: number
  skippedShared: boolean
  remoteError: string | null
}

export async function deleteDdnsRuleWithRemote(
  ruleId: string,
  options: {
    deleteRemote?: boolean
    fetchImpl?: FetchFn
  } = {},
): Promise<DeleteRuleResult | null> {
  const db = getDb()
  const existing = await db.select().from(ddnsRules).where(eq(ddnsRules.id, ruleId)).limit(1)
  if (existing.length === 0) return null

  const rule = existing[0]
  const fqdn = formatFqdn(rule.domain, rule.subdomain)
  const shouldDeleteRemote = options.deleteRemote !== false

  let remoteDeleted = false
  let deletedCount = 0
  let skippedShared = false
  let remoteError: string | null = null

  if (shouldDeleteRemote) {
    // Avoid deleting a remote DNS record if another local DDNS rule still targets the exact same RR + recordType
    const shared = await db
      .select({ id: ddnsRules.id })
      .from(ddnsRules)
      .where(
        and(
          ne(ddnsRules.id, rule.id),
          eq(ddnsRules.providerId, rule.providerId),
          eq(ddnsRules.domain, rule.domain),
          eq(ddnsRules.subdomain, rule.subdomain),
          eq(ddnsRules.recordType, rule.recordType),
        ),
      )
      .limit(1)

    if (shared.length > 0) {
      skippedShared = true
    } else {
      try {
        const { adapter } = await getDnsProviderAdapterById(rule.providerId, options.fetchImpl)
        const res = await adapter.deleteAddressRecord({
          domain: rule.domain,
          subdomain: rule.subdomain,
          type: rule.recordType,
        })
        remoteDeleted = true
        deletedCount = res.deletedCount
      } catch (err) {
        remoteError = err instanceof Error ? err.message : String(err)
      }
    }
  }

  await db.delete(ddnsRules).where(eq(ddnsRules.id, rule.id))

  return {
    rule,
    fqdn,
    remoteDeleted,
    deletedCount,
    skippedShared,
    remoteError,
  }
}

export async function runDueDdnsChecks(): Promise<void> {
  const db = getDb()
  const rules = await db.select().from(ddnsRules).where(eq(ddnsRules.enabled, true))
  const now = Date.now()

  for (const rule of rules) {
    const lastTs = rule.lastCheckedAt ? new Date(rule.lastCheckedAt).getTime() : 0
    const dueMs = Math.max(60, rule.intervalSec) * 1000
    if (!lastTs || now - lastTs >= dueMs) {
      try {
        await syncDdnsRule(rule.id)
      } catch (err) {
        console.error(`[DDNS] 规则 ${rule.name} 同步异常:`, err)
      }
    }
  }
}

export function startDdnsScheduler(): void {
  if (ddnsTimer) return
  // Check due rules every 30 seconds
  ddnsTimer = setInterval(() => {
    void runDueDdnsChecks()
  }, 30_000)
  ddnsTimer.unref?.()
}

export function stopDdnsScheduler(): void {
  if (ddnsTimer) {
    clearInterval(ddnsTimer)
    ddnsTimer = null
  }
}
