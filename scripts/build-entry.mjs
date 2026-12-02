import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))

await build({
  entryPoints: [path.join(rootDir, 'src/server/prod-entry.ts')],
  outfile: path.join(rootDir, 'dist/prod-server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  alias: {
    '@': path.join(rootDir, 'src'),
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  banner: {
    js: '// Bundled Hono + TanStack Start production entry\n',
  },
})

console.log(`Built dist/prod-server.mjs (v${pkg.version})`)
