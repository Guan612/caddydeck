import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { inject } from 'postject'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const distDir = path.join(rootDir, 'dist')
const clientDir = path.join(distDir, 'client')
const serverEntry = path.join(distDir, 'server', 'server.js')
const releaseDir = path.join(distDir, 'release')
const cacheDir = path.join(rootDir, '.cache', 'node')
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))

const targetArg = process.argv.find((a) => a.startsWith('--target='))?.split('=')[1] || 'linux-x64'
const nodeVersion = process.version // e.g. v24.15.0

function walkFiles(dir, baseDir = dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, baseDir))
    } else {
      const relPosix = '/' + path.relative(baseDir, full).split(path.sep).join('/')
      results.push({ key: relPosix, fullPath: full })
    }
  }
  return results
}

async function ensureTargetNodeBinary(target) {
  if (target === 'current') {
    return {
      binaryPath: process.execPath,
      outputName:
        process.platform === 'win32'
          ? 'ddns-proxy-dashboard.exe'
          : `ddns-proxy-dashboard-${process.platform}-${process.arch}`,
    }
  }

  const supported = {
    'linux-x64': { archive: `node-${nodeVersion}-linux-x64.tar.gz`, folder: `node-${nodeVersion}-linux-x64` },
    'linux-arm64': { archive: `node-${nodeVersion}-linux-arm64.tar.gz`, folder: `node-${nodeVersion}-linux-arm64` },
  }
  const spec = supported[target]
  if (!spec) {
    throw new Error(`不支持的目标平台: ${target}（支持 linux-x64 / linux-arm64 / current）`)
  }

  fs.mkdirSync(cacheDir, { recursive: true })
  const extractedNode = path.join(cacheDir, spec.folder, 'bin', 'node')
  if (!fs.existsSync(extractedNode)) {
    const archivePath = path.join(cacheDir, spec.archive)
    const url = `https://nodejs.org/dist/${nodeVersion}/${spec.archive}`
    console.log(`==> 下载官方 Node ${nodeVersion} (${target}): ${url}`)
    const res = await fetch(url)
    if (!res.ok) {
      throw new Error(`下载 Node 二进制失败: HTTP ${res.status} ${res.statusText}`)
    }
    const arrayBuf = await res.arrayBuffer()
    fs.writeFileSync(archivePath, Buffer.from(arrayBuf))

    console.log(`==> 解压 ${spec.archive} 中的 bin/node ...`)
    // --force-local prevents GNU tar from interpreting the Windows drive letter as a remote host
    const archivePathLocal = archivePath.split(path.sep).join('/')
    const cacheDirLocal = cacheDir.split(path.sep).join('/')
    execFileSync(
      'tar',
      [
        '--force-local',
        '-xzf',
        archivePathLocal,
        '-C',
        cacheDirLocal,
        `${spec.folder}/bin/node`,
      ],
      { stdio: 'inherit' },
    )
    fs.rmSync(archivePath, { force: true })
  }

  return {
    binaryPath: extractedNode,
    outputName: `ddns-proxy-dashboard-${target}`,
  }
}

async function main() {
  if (!fs.existsSync(serverEntry) || !fs.existsSync(clientDir)) {
    throw new Error('未找到 dist/client 或 dist/server/server.js，请先执行 pnpm build')
  }

  fs.mkdirSync(releaseDir, { recursive: true })

  // 1. Write temporary wrapper bridging static TanStack Start SSR handler + SEA server
  const wrapperPath = path.join(distDir, '_sea-wrapper.mjs')
  fs.writeFileSync(
    wrapperPath,
    `import tanstackHandler from './server/server.js'\n` +
      `import { startSeaServer } from '../src/server/sea-server.ts'\n` +
      `startSeaServer(tanstackHandler, ${JSON.stringify(clientDir)})\n`,
  )

  // 2. Bundle entire app (Hono + Drizzle + Better Auth + ACME + TanStack Start SSR) into ONE CJS file
  const cjsBundlePath = path.join(distDir, 'sea-bundle.cjs')
  console.log('==> 使用 esbuild 打包全栈单文件 CJS 产物...')
  await build({
    entryPoints: [wrapperPath],
    outfile: cjsBundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    minify: true,
    alias: {
      '@': path.join(rootDir, 'src'),
    },
    external: [
      'node:*',
      'bun:sqlite',
      'better-sqlite3',
      'pg',
      'mysql2',
      'tedious',
      'oracledb',
      'sqlite3',
    ],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      'import.meta.url': '__seaImportMetaUrl',
      'process.env.NODE_ENV': '"production"',
    },
    banner: {
      js: 'const __seaImportMetaUrl = require("node:url").pathToFileURL(__filename).href;\n',
    },
  })

  // 3. Generate Node SEA config embedding all dist/client static assets
  const clientFiles = walkFiles(clientDir)
  const assets = {}
  for (const f of clientFiles) {
    assets[f.key] = path.relative(rootDir, f.fullPath).split(path.sep).join('/')
  }

  const blobPath = path.join(distDir, 'sea-prep.blob')
  const seaConfigPath = path.join(distDir, 'sea-config.json')
  fs.writeFileSync(
    seaConfigPath,
    JSON.stringify(
      {
        main: path.relative(rootDir, cjsBundlePath).split(path.sep).join('/'),
        output: path.relative(rootDir, blobPath).split(path.sep).join('/'),
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        assets,
      },
      null,
      2,
    ),
  )

  console.log(`==> 生成 Node SEA Blob（内嵌 ${clientFiles.length} 个前端静态资源）...`)
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
    cwd: rootDir,
    stdio: 'inherit',
  })

  // 4. Obtain target platform Node binary and inject SEA blob
  const { binaryPath, outputName } = await ensureTargetNodeBinary(targetArg)
  const outBinaryPath = path.join(releaseDir, outputName)
  fs.copyFileSync(binaryPath, outBinaryPath)
  try {
    fs.chmodSync(outBinaryPath, 0o755)
  } catch {
    // ignore on Windows
  }

  console.log(`==> 注入 SEA Blob 到 ${outputName} ...`)
  const blobBuf = fs.readFileSync(blobPath)
  await inject(outBinaryPath, 'NODE_SEA_BLOB', blobBuf, {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    overwrite: true,
  })

  const sizeMb = (fs.statSync(outBinaryPath).size / 1024 / 1024).toFixed(1)
  console.log(`\n✓ 单文件可执行程序构建成功: ${outBinaryPath} (${sizeMb} MB)`)
}

main().catch((err) => {
  console.error('构建单文件二进制失败:', err)
  process.exit(1)
})
