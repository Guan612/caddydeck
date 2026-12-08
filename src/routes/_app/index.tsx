import { createFileRoute } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeftRight,
  Database,
  Globe,
  Network,
  RefreshCw,
  ShieldCheck,
  Wifi,
  WifiOff,
  XOctagon,
} from 'lucide-react'
import { toast } from '@/components/ui'
import { useOverview, useRefreshPublicIp } from '@/hooks/api'
import { formatRelativeTime } from '@/lib/format'
import type { DashboardOverviewDTO } from '@/lib/schemas'

export const Route = createFileRoute('/_app/')({
  component: OverviewPage,
})

function OverviewPage() {
  const { data: overview, isLoading, isFetching, refetch } = useOverview()
  const refreshIp = useRefreshPublicIp()

  const handleRefreshIp = async () => {
    try {
      const res = await refreshIp.mutateAsync()
      const parts = [
        res.publicIp.ipv4 ? `IPv4: ${res.publicIp.ipv4}` : null,
        res.publicIp.ipv6 ? `IPv6: ${res.publicIp.ipv6}` : null,
      ].filter(Boolean)
      if (!parts.length) {
        toast.error('未检测到有效的公网 IP，请检查网络或改用本机网卡来源')
        return
      }
      if (res.publicIp.mismatch) {
        toast.warning(
          `探测源返回了不同的出口 IP（${res.publicIp.mismatchDetail ?? ''}），可能存在代理/多线路出口`,
        )
        return
      }
      toast.success(`公网 IP 已刷新（${parts.join(' · ')}）`)
    } catch (err) {
      toast.error(err instanceof Error ? `公网 IP 刷新失败：${err.message}` : '公网 IP 刷新失败')
    }
  }

  const handleRefetch = async () => {
    const res = await refetch()
    if (res.isError) {
      toast.error('刷新面板数据失败')
    } else {
      toast.success('面板数据已刷新')
    }
  }

  if (isLoading || !overview) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-3">
        <span className="loading loading-spinner loading-md text-primary" />
        <span className="text-sm text-base-content/60">正在加载面板数据…</span>
      </div>
    )
  }

  const { caddy, publicIp, stats, alerts, recentDdnsLogs, recentCertLogs, recentAuditLogs } =
    overview

  const ipWarn = publicIp.mismatch
  const ipSuffix = ipWarn ? '（探测源不一致，疑似代理出口）' : ''

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">运维总览</h1>
          <p className="mt-1 text-xs text-base-content/60">
            每 30 秒自动刷新 · 公网 IP 检测于 {formatRelativeTime(publicIp.checkedAt)}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void handleRefreshIp()}
            disabled={refreshIp.isPending}
            className="btn btn-outline btn-sm gap-1.5"
          >
            <RefreshCw size={13} className={refreshIp.isPending ? 'animate-spin' : ''} />
            {refreshIp.isPending ? '探测中…' : '刷新公网 IP'}
          </button>
          <button
            type="button"
            onClick={() => void handleRefetch()}
            disabled={isFetching}
            className="btn btn-ghost btn-sm gap-1.5"
          >
            <RefreshCw size={13} className={isFetching ? 'animate-spin' : ''} />
            刷新面板
          </button>
        </div>
      </div>

      {/* Primary Network & Engine Stats */}
      <div className="stats stats-vertical lg:stats-horizontal w-full border border-base-300 bg-base-100 shadow-sm">
        <div className="stat">
          <div
            className={`stat-figure ${publicIp.ipv4 && !ipWarn ? 'text-success' : 'text-warning'}`}
            title={ipWarn ? (publicIp.mismatchDetail ?? undefined) : undefined}
          >
            <Network size={26} />
          </div>
          <div className="stat-title">公网 IPv4</div>
          <div
            className="stat-value font-mono text-lg"
            title={ipWarn ? (publicIp.mismatchDetail ?? undefined) : undefined}
          >
            {publicIp.ipv4 ?? '未检测到'}
          </div>
          <div className="stat-desc">用于 DDNS A 记录探测{ipSuffix}</div>
        </div>

        <div className="stat">
          <div
            className={`stat-figure ${publicIp.ipv6 && !ipWarn ? 'text-success' : 'text-warning'}`}
            title={ipWarn ? (publicIp.mismatchDetail ?? undefined) : undefined}
          >
            <Network size={26} />
          </div>
          <div className="stat-title">公网 IPv6</div>
          <div
            className="stat-value truncate font-mono text-lg"
            title={publicIp.ipv6 ?? undefined}
          >
            {publicIp.ipv6 ?? '未检测到'}
          </div>
          <div className="stat-desc">用于 DDNS AAAA 记录探测{ipSuffix}</div>
        </div>

        <div className="stat">
          <div className={`stat-figure ${caddy.connected ? 'text-success' : 'text-warning'}`}>
            {caddy.connected ? <Wifi size={26} /> : <WifiOff size={26} />}
          </div>
          <div className="stat-title">Caddy Admin API</div>
          <div className={`stat-value text-lg ${caddy.connected ? 'text-success' : 'text-warning'}`}>
            {caddy.connected ? '已连接' : '未连接'}
          </div>
          <div className="stat-desc font-mono">{caddy.adminUrl}</div>
        </div>

        <div className="stat">
          <div className="stat-figure text-primary">
            <ArrowLeftRight size={26} />
          </div>
          <div className="stat-title">反向代理站点</div>
          <div className="stat-value text-2xl">
            {stats.proxiesEnabled} <span className="text-base font-normal text-base-content/50">/ {stats.proxiesTotal}</span>
          </div>
          <div className="stat-desc">已加载证书 {caddy.loadedCertsCount} 本</div>
        </div>
      </div>

      {/* Alerts */}
      {alerts.length > 0 ? (
        <div className="space-y-2.5">
          {alerts.map((alert: DashboardOverviewDTO['alerts'][number], idx: number) => (
            <div
              key={idx}
              role="alert"
              className={`alert alert-soft ${alert.level === 'error' ? 'alert-error' : 'alert-warning'}`}
            >
              {alert.level === 'error' ? <XOctagon size={18} /> : <AlertTriangle size={18} />}
              <div>
                <h3 className="text-sm font-semibold">{alert.title}</h3>
                <div className="text-xs opacity-80">{alert.detail}</div>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Secondary Module Stats */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="card border border-base-300 bg-base-100 shadow-sm">
          <div className="card-body p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-base-content/60">DDNS 规则</span>
              <Globe size={18} className={stats.ddnsError > 0 ? 'text-error' : 'text-success'} />
            </div>
            <div className="text-2xl font-bold">
              {stats.ddnsHealthy}{' '}
              <span className="text-sm font-normal text-base-content/50">/ {stats.ddnsTotal}</span>
            </div>
            <div className="text-xs text-base-content/60">
              {stats.ddnsError > 0 ? `${stats.ddnsError} 条规则同步异常` : '全部运行正常'}
            </div>
          </div>
        </div>

        <div className="card border border-base-300 bg-base-100 shadow-sm">
          <div className="card-body p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-base-content/60">SSL 证书</span>
              <ShieldCheck
                size={18}
                className={
                  stats.certsExpiring > 0 || stats.certsError > 0 ? 'text-warning' : 'text-success'
                }
              />
            </div>
            <div className="text-2xl font-bold">
              {stats.certsActive}{' '}
              <span className="text-sm font-normal text-base-content/50">/ {stats.certsTotal}</span>
            </div>
            <div className="text-xs text-base-content/60">
              {stats.certsExpiring > 0 ? `${stats.certsExpiring} 本即将过期` : '均在有效期内'}
            </div>
          </div>
        </div>

        <div className="card border border-base-300 bg-base-100 shadow-sm">
          <div className="card-body p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-base-content/60">启用中的反代</span>
              <ArrowLeftRight size={18} className="text-primary" />
            </div>
            <div className="text-2xl font-bold">{stats.proxiesEnabled}</div>
            <div className="text-xs text-base-content/60">活跃 Caddy 路由 {caddy.activeRoutesCount} 条</div>
          </div>
        </div>

        <div className="card border border-base-300 bg-base-100 shadow-sm">
          <div className="card-body p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-base-content/60">DNS 服务商凭据</span>
              <Database size={18} className="text-info" />
            </div>
            <div className="text-2xl font-bold">{stats.providersTotal}</div>
            <div className="text-xs text-base-content/60">Cloudflare / 阿里云 / DNSPod</div>
          </div>
        </div>
      </div>

      {/* Recent Activity */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <ActivityCard
          title="最近 DDNS 同步"
          items={recentDdnsLogs.map((log) => ({
            key: log.id,
            title: `${log.fqdn} · ${log.status === 'updated' ? '已更新' : log.status === 'unchanged' ? '无变化' : '失败'}`,
            detail: log.message,
            at: log.createdAt,
            badge:
              log.status === 'error'
                ? 'badge-error'
                : log.status === 'updated'
                  ? 'badge-success'
                  : 'badge-ghost',
          }))}
        />
        <ActivityCard
          title="最近证书操作"
          items={recentCertLogs.map((log) => ({
            key: log.id,
            title: `${log.certName} · ${log.action === 'issue' ? '签发' : log.action === 'renew' ? '续签' : '上传'}${log.status === 'success' ? '成功' : '失败'}`,
            detail: log.message,
            at: log.createdAt,
            badge: log.status === 'success' ? 'badge-success' : 'badge-error',
          }))}
        />
        <ActivityCard
          title="最近操作审计"
          items={recentAuditLogs.map((log) => ({
            key: log.id,
            title: `${log.actor} · ${log.action}`,
            detail: log.detail,
            at: log.createdAt,
            badge: 'badge-neutral',
          }))}
        />
      </div>
    </div>
  )
}

function ActivityCard(props: {
  title: string
  items: Array<{ key: string; title: string; detail: string; at: string; badge: string }>
}) {
  return (
    <div className="card border border-base-300 bg-base-100 shadow-sm">
      <div className="card-body p-4">
        <h2 className="card-title text-sm">{props.title}</h2>
        {props.items.length === 0 ? (
          <div className="py-8 text-center text-xs text-base-content/50">暂无记录</div>
        ) : (
          <ul className="divide-y divide-base-300/60">
            {props.items.slice(0, 8).map((item) => (
              <li key={item.key} className="flex items-start gap-2.5 py-2.5 first:pt-1 last:pb-0">
                <span className={`badge badge-xs mt-1.5 shrink-0 ${item.badge}`} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium">{item.title}</div>
                  <div className="truncate text-xs text-base-content/60">{item.detail}</div>
                  <div className="text-[11px] text-base-content/45">
                    {formatRelativeTime(item.at)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
