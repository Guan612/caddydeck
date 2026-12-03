import { useEffect, useState } from 'react'
import { Link, Outlet } from '@tanstack/react-router'
import {
  Activity,
  ArrowLeftRight,
  Database,
  Globe,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Palette,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react'
import { toast } from '@/components/ui'
import { useCaddyReload, useLogout, useOverview, useUpdateCheck } from '@/hooks/api'
import { formatRelativeTime } from '@/lib/format'

const NAV_ITEMS = [
  { to: '/', label: '总览', icon: LayoutDashboard },
  { to: '/domains', label: '域名管理', icon: Layers },
  { to: '/proxies', label: '反向代理', icon: ArrowLeftRight },
  { to: '/ddns', label: 'DDNS 动态解析', icon: Globe },
  { to: '/certificates', label: 'SSL 证书', icon: ShieldCheck },
  { to: '/providers', label: 'DNS 服务商', icon: Database },
  { to: '/settings', label: '系统设置', icon: KeyRound },
] as const

const THEMES = [
  { id: 'night', label: 'Night 深蓝' },
  { id: 'dim', label: 'Dim 暗灰' },
  { id: 'nord', label: 'Nord 浅蓝' },
  { id: 'light', label: 'Light 浅色' },
] as const

export function AppShell() {
  const { data: overview } = useOverview()
  const { data: updateInfo } = useUpdateCheck()
  const logout = useLogout()
  const caddyReload = useCaddyReload()
  const [theme, setTheme] = useState<string>('night')

  useEffect(() => {
    const saved = localStorage.getItem('dpd-theme')
    if (saved) setTheme(saved)
  }, [])

  const applyTheme = (next: string) => {
    setTheme(next)
    document.documentElement.setAttribute('data-theme', next)
    try {
      localStorage.setItem('dpd-theme', next)
    } catch {
      // ignore storage errors
    }
    const label = THEMES.find((t) => t.id === next)?.label ?? next
    toast.success(`已切换主题：${label}`)
  }

  const handleSyncCaddy = async () => {
    try {
      const res = await caddyReload.mutateAsync()
      const routes = res.build?.activeRoutesCount ?? 0
      const certs = res.build?.loadedCertsCount ?? 0
      toast.success(`Caddy 配置同步成功（${routes} 条路由，${certs} 本证书）`)
      if (res.build?.warnings?.length) {
        toast.warning(res.build.warnings[0])
      }
    } catch (err) {
      toast.error(err instanceof Error ? `Caddy 同步失败：${err.message}` : 'Caddy 同步失败')
    }
  }

  const caddy = overview?.caddy

  return (
    <div className="drawer lg:drawer-open min-h-screen bg-base-200">
      <input id="app-drawer" type="checkbox" className="drawer-toggle" />

      {/* Main Content */}
      <div className="drawer-content flex min-w-0 flex-col">
        {/* Top Navbar */}
        <header className="navbar sticky top-0 z-30 min-h-14 border-b border-base-300 bg-base-100/90 px-4 backdrop-blur">
          <div className="flex flex-1 items-center gap-3">
            <label
              htmlFor="app-drawer"
              aria-label="打开菜单"
              className="btn btn-ghost btn-sm btn-square lg:hidden"
            >
              <Menu size={18} />
            </label>

            <span
              className={`badge badge-sm gap-1.5 ${
                caddy?.connected ? 'badge-success badge-soft' : 'badge-warning badge-soft'
              }`}
            >
              <Activity size={12} />
              Caddy {caddy?.connected ? '已连接' : '未连接'}
            </span>
            {caddy?.connected ? (
              <span className="hidden text-xs text-base-content/60 sm:inline">
                {caddy.activeRoutesCount} 条路由 · {caddy.loadedCertsCount} 本证书 ·{' '}
                {formatRelativeTime(caddy.lastSyncAt)}
              </span>
            ) : (
              <span className="hidden text-xs text-base-content/55 sm:inline">
                反代配置暂存本地，待 Caddy 上线后自动同步
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Theme Switcher */}
            <div className="dropdown dropdown-end">
              <div
                tabIndex={0}
                role="button"
                className="btn btn-ghost btn-sm gap-1.5 font-normal"
                title="切换界面主题"
              >
                <Palette size={15} />
                <span className="hidden sm:inline text-xs">主题</span>
              </div>
              <ul
                tabIndex={0}
                className="dropdown-content menu z-50 mt-2 w-40 rounded-box border border-base-300 bg-base-100 p-1.5 shadow-xl"
              >
                {THEMES.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => applyTheme(t.id)}
                      className={theme === t.id ? 'menu-active' : ''}
                    >
                      {t.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <button
              type="button"
              onClick={() => void handleSyncCaddy()}
              disabled={caddyReload.isPending}
              className="btn btn-outline btn-sm gap-1.5"
            >
              <RefreshCw size={13} className={caddyReload.isPending ? 'animate-spin' : ''} />
              {caddyReload.isPending ? '同步中…' : '同步 Caddy'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-5 md:p-6">
          <Outlet />
        </main>
      </div>

      {/* Sidebar Drawer */}
      <div className="drawer-side z-40">
        <label htmlFor="app-drawer" aria-label="关闭菜单" className="drawer-overlay" />
        <aside className="flex min-h-full w-64 flex-col border-r border-base-300 bg-base-100">
          <div className="flex items-center gap-3 border-b border-base-300 px-5 py-4">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-content shadow-sm">
              <Server size={19} />
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight">CaddyDeck</div>
              <div className="text-xs text-base-content/55">Linux 反代与 DDNS</div>
            </div>
          </div>

          <ul className="menu w-full flex-1 gap-1 p-3">
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  activeProps={{ className: 'menu-active font-medium' }}
                  activeOptions={{ exact: item.to === '/' }}
                >
                  <item.icon size={17} />
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>

          <div className="space-y-2 border-t border-base-300 p-3">
            <div className="flex items-center justify-between px-2 text-xs text-base-content/55">
              <span className="font-mono">
                CaddyDeck v{updateInfo?.currentVersion ?? '1.3.0'}
              </span>
              {updateInfo?.hasUpdate && updateInfo.latestVersion ? (
                <Link
                  to="/settings"
                  className="badge badge-warning badge-xs font-medium hover:brightness-110"
                  title="点击前往检查并升级"
                >
                  新版本 v{updateInfo.latestVersion}
                </Link>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => logout.mutate()}
              className="btn btn-ghost btn-sm w-full justify-start gap-2.5 text-base-content/70 hover:text-error"
            >
              <LogOut size={16} />
              退出登录
            </button>
          </div>
        </aside>
      </div>
    </div>
  )
}
