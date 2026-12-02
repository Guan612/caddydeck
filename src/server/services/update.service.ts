import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import sea from 'node:sea'
import type { UpdateCheckDTO } from '@/lib/schemas'
import type { FetchFn } from '@/server/providers/dns/types'

declare const __APP_VERSION__: string | undefined

const DEFAULT_REPO = 'Guan612/caddydeck'
const CACHE_TTL_MS = 5 * 60 * 1000

export function getAppVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__) {
    return __APP_VERSION__
  }
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string }
      if (pkg.version) return pkg.version
    }
  } catch {
    // ignore
  }
  return '1.1.0'
}

export function getUpdateRepo(): string {
  return (process.env.UPDATE_REPO || DEFAULT_REPO).trim()
}

export function normalizeVersion(v: string): string {
  return v.trim().replace(/^v/i, '')
}

/**
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const pb = normalizeVersion(b)
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length, 3)
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da !== db) return da - db
  }
  return 0
}

export function resolveBinaryAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform !== 'linux') return null
  if (arch === 'x64') return 'ddns-proxy-dashboard-linux-x64'
  if (arch === 'arm64') return 'ddns-proxy-dashboard-linux-arm64'
  return null
}

function applyGhProxy(url: string, ghProxy?: string): string {
  const prefix = (ghProxy ?? process.env.GH_PROXY ?? '').trim()
  if (!prefix) return url
  return `${prefix.replace(/\/+$/, '')}/${url}`
}

interface GithubReleasePayload {
  tag_name?: string
  html_url?: string
  body?: string
  published_at?: string
  assets?: Array<{
    name: string
    browser_download_url: string
  }>
}

let cachedResult: { at: number; data: UpdateCheckDTO } | null = null
let updateInProgress = false

export function resetUpdateCacheForTests(): void {
  cachedResult = null
}

export async function checkForUpdate(options: {
  force?: boolean
  fetchImpl?: FetchFn
} = {}): Promise<UpdateCheckDTO> {
  const currentVersion = getAppVersion()
  const repo = getUpdateRepo()
  const assetName = resolveBinaryAssetName()
  const canSelfUpdate = Boolean(sea.isSea() && process.platform === 'linux' && assetName)

  const now = Date.now()
  if (!options.force && cachedResult && now - cachedResult.at < CACHE_TTL_MS) {
    return cachedResult.data
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)

  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `CaddyDeck/${currentVersion}`,
      },
    })

    if (!res.ok) {
      throw new Error(`GitHub Releases 查询失败 (HTTP ${res.status})`)
    }

    const release = (await res.json()) as GithubReleasePayload
    const latestRaw = release.tag_name || ''
    const latestVersion = latestRaw ? normalizeVersion(latestRaw) : null
    const hasUpdate = latestVersion ? compareSemver(latestVersion, currentVersion) > 0 : false
    const matchedAsset = assetName
      ? (release.assets ?? []).find((a) => a.name === assetName)
      : undefined

    const data: UpdateCheckDTO = {
      currentVersion,
      latestVersion,
      hasUpdate,
      repo,
      releaseUrl: release.html_url || `https://github.com/${repo}/releases`,
      releaseNotes: (release.body || '').trim(),
      publishedAt: release.published_at || null,
      assetName,
      assetUrl: matchedAsset?.browser_download_url ?? null,
      canSelfUpdate: canSelfUpdate && Boolean(matchedAsset?.browser_download_url),
      checkedAt: new Date(now).toISOString(),
      error: null,
    }
    cachedResult = { at: now, data }
    return data
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    return {
      currentVersion,
      latestVersion: cachedResult?.data.latestVersion ?? null,
      hasUpdate: cachedResult?.data.hasUpdate ?? false,
      repo,
      releaseUrl: `https://github.com/${repo}/releases`,
      releaseNotes: '',
      publishedAt: null,
      assetName,
      assetUrl: null,
      canSelfUpdate: false,
      checkedAt: new Date(now).toISOString(),
      error: errMsg,
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function performSelfUpdate(options: {
  ghProxy?: string
  fetchImpl?: FetchFn
} = {}): Promise<{ version: string; restarted: boolean }> {
  if (updateInProgress) {
    throw new Error('正在执行在线升级，请稍候')
  }

  const info = await checkForUpdate({ force: true, fetchImpl: options.fetchImpl })
  if (info.error || !info.latestVersion) {
    throw new Error(info.error || '未能获取最新版本信息')
  }
  if (!info.hasUpdate) {
    throw new Error(`当前已是最新版本 (v${info.currentVersion})`)
  }
  if (!info.canSelfUpdate || !info.assetUrl || !info.assetName) {
    throw new Error('当前运行模式不支持内置二进制自更新，请使用 Docker 或安装脚本升级')
  }

  const execPath = process.execPath
  const dir = path.dirname(execPath)
  const tmpPath = path.join(dir, `.caddydeck-update-${Date.now()}.tmp`)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  updateInProgress = true
  try {
    // 1. Download new binary
    const downloadUrl = applyGhProxy(info.assetUrl, options.ghProxy)
    const binRes = await fetchImpl(downloadUrl, {
      method: 'GET',
      headers: { 'User-Agent': `CaddyDeck/${info.currentVersion}` },
    })
    if (!binRes.ok) {
      throw new Error(`下载新版本二进制失败 (HTTP ${binRes.status})`)
    }
    const binBuf = Buffer.from(await binRes.arrayBuffer())

    // Verify Linux ELF magic bytes (\x7fELF)
    if (
      binBuf.length < 1024 * 1024 ||
      binBuf[0] !== 0x7f ||
      binBuf[1] !== 0x45 ||
      binBuf[2] !== 0x4c ||
      binBuf[3] !== 0x46
    ) {
      throw new Error('下载的文件不是有效的 Linux ELF 可执行程序，已中止升级')
    }

    // 2. Verify SHA256 if SHA256SUMS.txt exists in the same release
    const shaUrl = applyGhProxy(
      info.assetUrl.replace(info.assetName, 'SHA256SUMS.txt'),
      options.ghProxy,
    )
    try {
      const shaRes = await fetchImpl(shaUrl, {
        method: 'GET',
        headers: { 'User-Agent': `CaddyDeck/${info.currentVersion}` },
      })
      if (shaRes.ok) {
        const text = await shaRes.text()
        const line = text
          .split('\n')
          .find((l) => l.trim().endsWith(info.assetName!))
        if (line) {
          const expectedHash = line.trim().split(/\s+/)[0].toLowerCase()
          const actualHash = crypto.createHash('sha256').update(binBuf).digest('hex')
          if (expectedHash.length === 64 && actualHash !== expectedHash) {
            throw new Error(`SHA256 校验不匹配，已中止升级 (期望 ${expectedHash.slice(0, 12)}…)`)
          }
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('SHA256 校验不匹配')) {
        throw err
      }
      // If SHA256SUMS.txt fetch failed transiently, continue because ELF check already passed
    }

    // 3. Write temp file and atomically replace running executable (Linux rename avoids ETXTBSY)
    fs.writeFileSync(tmpPath, binBuf, { mode: 0o755 })
    fs.chmodSync(tmpPath, 0o755)
    fs.renameSync(tmpPath, execPath)

    // 4. Schedule clean exit so systemd Restart=always boots the new binary immediately
    setTimeout(() => {
      process.exit(0)
    }, 800)

    return { version: info.latestVersion, restarted: true }
  } catch (err) {
    fs.rmSync(tmpPath, { force: true })
    throw err
  } finally {
    updateInProgress = false
  }
}
