import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import sea from 'node:sea'
import type { UpdateCheckDTO } from '@/lib/schemas'
import type { FetchFn } from '@/server/providers/dns/types'
import { validateGhProxyUrl } from '@/server/security'

declare const __APP_VERSION__: string | undefined

const DEFAULT_REPO = 'Guan612/caddydeck'
const CACHE_TTL_MS = 30 * 60 * 1000
const MAX_BINARY_SIZE_BYTES = 200 * 1024 * 1024 // 200 MB
const GITHUB_ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

function isTrustedGithubHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (
      parsed.protocol === 'https:' &&
      GITHUB_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())
    )
  } catch {
    return false
  }
}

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
  return '1.4.1'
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
  const validatedPrefix = validateGhProxyUrl(ghProxy ?? process.env.GH_PROXY)
  if (!validatedPrefix) return url
  return `${validatedPrefix}/${url}`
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

interface InternalUpdateCheck extends UpdateCheckDTO {
  sha256SumsUrl?: string | null
}

let cachedResult: { at: number; etag?: string | null; data: InternalUpdateCheck } | null = null
let updateInProgress = false

export function resetUpdateCacheForTests(): void {
  cachedResult = null
}

async function fetchLatestTagViaRedirect(
  repo: string,
  currentVersion: string,
  fetchImpl: FetchFn,
  signal: AbortSignal,
): Promise<string | null> {
  const res = await fetchImpl(`https://github.com/${repo}/releases/latest`, {
    method: 'HEAD',
    redirect: 'manual',
    signal,
    headers: {
      'User-Agent': `CaddyDeck/${currentVersion}`,
    },
  })

  const location = res.headers.get('location') || res.url || ''
  const match = location.match(/\/releases\/tag\/([^/?#]+)/i)
  if (match?.[1]) {
    return decodeURIComponent(match[1])
  }
  return null
}

function buildFallbackCheckFromTag(params: {
  tagName: string
  repo: string
  currentVersion: string
  assetName: string | null
  canSelfUpdateBase: boolean
  now: number
}): InternalUpdateCheck {
  const latestVersion = normalizeVersion(params.tagName)
  const hasUpdate = latestVersion ? compareSemver(latestVersion, params.currentVersion) > 0 : false
  const encodedTag = encodeURIComponent(params.tagName)
  const releaseUrl = `https://github.com/${params.repo}/releases/tag/${encodedTag}`
  const assetUrl = params.assetName
    ? `https://github.com/${params.repo}/releases/download/${encodedTag}/${params.assetName}`
    : null
  const sha256SumsUrl = `https://github.com/${params.repo}/releases/download/${encodedTag}/SHA256SUMS.txt`

  return {
    currentVersion: params.currentVersion,
    latestVersion,
    hasUpdate,
    repo: params.repo,
    releaseUrl,
    releaseNotes: '',
    publishedAt: null,
    assetName: params.assetName,
    assetUrl,
    sha256SumsUrl,
    canSelfUpdate: params.canSelfUpdateBase && Boolean(assetUrl && sha256SumsUrl),
    checkedAt: new Date(params.now).toISOString(),
    error: null,
  }
}

export async function checkForUpdate(options: {
  force?: boolean
  fetchImpl?: FetchFn
} = {}): Promise<UpdateCheckDTO> {
  const res = await checkForUpdateInternal(options)
  const { sha256SumsUrl: _ignored, ...dto } = res
  return dto
}

async function checkForUpdateInternal(options: {
  force?: boolean
  fetchImpl?: FetchFn
} = {}): Promise<InternalUpdateCheck> {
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
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': `CaddyDeck/${currentVersion}`,
    }
    const ghToken = process.env.GITHUB_TOKEN?.trim()
    if (ghToken) {
      headers.Authorization = `Bearer ${ghToken}`
    }
    if (cachedResult?.etag) {
      headers['If-None-Match'] = cachedResult.etag
    }

    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      signal: controller.signal,
      headers,
    })

    // 304 Not Modified does not count against GitHub API rate limits
    if (res.status === 304 && cachedResult) {
      const refreshed: InternalUpdateCheck = {
        ...cachedResult.data,
        checkedAt: new Date(now).toISOString(),
        error: null,
      }
      cachedResult = { at: now, etag: cachedResult.etag, data: refreshed }
      return refreshed
    }

    if (!res.ok) {
      // Fallback to github.com /releases/latest 302 redirect (not subject to 60/hr API rate limit)
      if (res.status === 403 || res.status === 429) {
        try {
          const fallbackTag = await fetchLatestTagViaRedirect(
            repo,
            currentVersion,
            fetchImpl,
            controller.signal,
          )
          if (fallbackTag) {
            const fallbackData = buildFallbackCheckFromTag({
              tagName: fallbackTag,
              repo,
              currentVersion,
              assetName,
              canSelfUpdateBase: canSelfUpdate,
              now,
            })
            cachedResult = { at: now, etag: cachedResult?.etag ?? null, data: fallbackData }
            return fallbackData
          }
        } catch {
          // Fall through to rate-limit friendly message below
        }
        throw new Error(`GitHub 接口请求过于频繁 (HTTP ${res.status})，请稍后再试`)
      }
      throw new Error(`GitHub Releases 查询失败 (HTTP ${res.status})`)
    }

    const release = (await res.json()) as GithubReleasePayload
    const latestRaw = release.tag_name || ''
    const latestVersion = latestRaw ? normalizeVersion(latestRaw) : null
    const hasUpdate = latestVersion ? compareSemver(latestVersion, currentVersion) > 0 : false
    const assets = release.assets ?? []
    const matchedAsset = assetName ? assets.find((a) => a.name === assetName) : undefined
    const shaAsset = assets.find((a) => a.name === 'SHA256SUMS.txt')

    const assetUrl =
      matchedAsset?.browser_download_url && isTrustedGithubHttpsUrl(matchedAsset.browser_download_url)
        ? matchedAsset.browser_download_url
        : null

    const sha256SumsUrl =
      shaAsset?.browser_download_url && isTrustedGithubHttpsUrl(shaAsset.browser_download_url)
        ? shaAsset.browser_download_url
        : assetUrl && assetName
          ? assetUrl.replace(assetName, 'SHA256SUMS.txt')
          : null

    const releaseUrl =
      release.html_url && isTrustedGithubHttpsUrl(release.html_url)
        ? release.html_url
        : `https://github.com/${repo}/releases`

    const data: InternalUpdateCheck = {
      currentVersion,
      latestVersion,
      hasUpdate,
      repo,
      releaseUrl,
      releaseNotes: (release.body || '').trim(),
      publishedAt: release.published_at || null,
      assetName,
      assetUrl,
      sha256SumsUrl,
      canSelfUpdate: canSelfUpdate && Boolean(assetUrl && sha256SumsUrl),
      checkedAt: new Date(now).toISOString(),
      error: null,
    }
    cachedResult = { at: now, etag: res.headers.get('etag'), data }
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
      sha256SumsUrl: null,
      canSelfUpdate: false,
      checkedAt: new Date(now).toISOString(),
      error: errMsg,
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function verifyAndExtractSha256(
  sha256SumsText: string,
  assetName: string,
  binBuf: Buffer,
): Promise<void> {
  const line = sha256SumsText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => {
      if (!l) return false
      const parts = l.split(/\s+/)
      if (parts.length < 2) return false
      const file = parts[parts.length - 1].replace(/^\*/, '')
      return file === assetName
    })

  if (!line) {
    throw new Error(`SHA256SUMS.txt 中未找到目标文件 ${assetName} 的校验摘要，已中止升级`)
  }

  const expectedHash = line.split(/\s+/)[0].toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(expectedHash)) {
    throw new Error('SHA256SUMS.txt 中的校验摘要格式无效，已中止升级')
  }

  const actualHash = crypto.createHash('sha256').update(binBuf).digest('hex')
  if (actualHash !== expectedHash) {
    throw new Error(`SHA256 校验不匹配，已中止升级 (期望 ${expectedHash.slice(0, 12)}…)`)
  }
}

export async function performSelfUpdate(options: {
  ghProxy?: string
  fetchImpl?: FetchFn
} = {}): Promise<{ version: string; restarted: boolean }> {
  if (updateInProgress) {
    throw new Error('正在执行在线升级，请稍候')
  }

  // Validate ghProxy upfront before touching network or disk
  validateGhProxyUrl(options.ghProxy ?? process.env.GH_PROXY)

  const info = await checkForUpdateInternal({ force: true, fetchImpl: options.fetchImpl })
  if (info.error || !info.latestVersion) {
    throw new Error(info.error || '未能获取最新版本信息')
  }
  if (!info.hasUpdate) {
    throw new Error(`当前已是最新版本 (v${info.currentVersion})`)
  }
  if (!info.canSelfUpdate || !info.assetUrl || !info.assetName || !info.sha256SumsUrl) {
    throw new Error('当前运行模式不支持内置二进制自更新，请使用 Docker 或安装脚本升级')
  }
  if (!isTrustedGithubHttpsUrl(info.assetUrl) || !isTrustedGithubHttpsUrl(info.sha256SumsUrl)) {
    throw new Error('发布资产地址未通过来源校验，已中止升级')
  }

  const execPath = process.execPath
  const dir = path.dirname(execPath)
  const tmpPath = path.join(dir, `.caddydeck-update-${Date.now()}.tmp`)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  updateInProgress = true
  try {
    // 1. Fetch official SHA256SUMS.txt directly from GitHub (never via untrusted ghProxy; fail-closed)
    const shaController = new AbortController()
    const shaTimer = setTimeout(() => shaController.abort(), 15_000)
    let shaText: string
    try {
      const shaRes = await fetchImpl(info.sha256SumsUrl, {
        method: 'GET',
        signal: shaController.signal,
        headers: { 'User-Agent': `CaddyDeck/${info.currentVersion}` },
      })
      if (!shaRes.ok) {
        throw new Error(`无法从 GitHub 官方获取 SHA256SUMS.txt (HTTP ${shaRes.status})，已中止升级`)
      }
      shaText = await shaRes.text()
    } finally {
      clearTimeout(shaTimer)
    }

    // 2. Download new binary (optionally via validated HTTPS ghProxy)
    const downloadUrl = applyGhProxy(info.assetUrl, options.ghProxy)
    const binController = new AbortController()
    const binTimer = setTimeout(() => binController.abort(), 120_000)
    let binBuf: Buffer
    try {
      const binRes = await fetchImpl(downloadUrl, {
        method: 'GET',
        signal: binController.signal,
        headers: { 'User-Agent': `CaddyDeck/${info.currentVersion}` },
      })
      if (!binRes.ok) {
        throw new Error(`下载新版本二进制失败 (HTTP ${binRes.status})`)
      }
      const declaredLength = Number(binRes.headers.get('content-length') || '0')
      if (declaredLength > MAX_BINARY_SIZE_BYTES) {
        throw new Error('下载文件体积超出安全上限，已中止升级')
      }
      binBuf = Buffer.from(await binRes.arrayBuffer())
    } finally {
      clearTimeout(binTimer)
    }

    if (binBuf.length > MAX_BINARY_SIZE_BYTES) {
      throw new Error('下载文件体积超出安全上限，已中止升级')
    }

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

    // 3. Strictly verify SHA256 against official GitHub SHA256SUMS.txt (fail-closed)
    await verifyAndExtractSha256(shaText, info.assetName, binBuf)

    // 4. Write temp file and atomically replace running executable (Linux rename avoids ETXTBSY)
    fs.writeFileSync(tmpPath, binBuf, { mode: 0o755 })
    fs.chmodSync(tmpPath, 0o755)
    fs.renameSync(tmpPath, execPath)

    // 5. Schedule clean exit so systemd Restart=always boots the new binary immediately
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
