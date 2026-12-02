export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '从未'
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return iso
  const diffSec = Math.floor((Date.now() - ts) / 1000)
  if (diffSec < 0) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  return `${Math.floor(diffSec / 86400)} 天前`
}

export function maskSecret(value: string): string {
  if (!value) return ''
  if (value.length <= 6) return '••••••'
  return `${value.slice(0, 3)}••••••${value.slice(-4)}`
}

export function computeDaysRemaining(notAfterIso: string | null | undefined): number | null {
  if (!notAfterIso) return null
  const expiry = new Date(notAfterIso).getTime()
  if (Number.isNaN(expiry)) return null
  return Math.ceil((expiry - Date.now()) / (1000 * 60 * 60 * 24))
}

export function formatFqdn(domain: string, subdomain: string): string {
  const cleanSub = subdomain.trim().toLowerCase()
  const cleanDomain = domain.trim().toLowerCase()
  if (!cleanSub || cleanSub === '@') return cleanDomain
  return `${cleanSub}.${cleanDomain}`
}

export function domainMatchesPattern(hostname: string, pattern: string): boolean {
  const h = hostname.toLowerCase()
  const p = pattern.toLowerCase()
  if (h === p) return true
  if (p.startsWith('*.')) {
    const base = p.slice(2)
    // Wildcard matches single subdomain level: a.example.com matches *.example.com, not example.com or a.b.example.com
    if (!h.endsWith(`.${base}`)) return false
    const prefix = h.slice(0, -(base.length + 1))
    return prefix.length > 0 && !prefix.includes('.')
  }
  return false
}
