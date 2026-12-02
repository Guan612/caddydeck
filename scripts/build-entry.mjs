import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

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
  banner: {
    js: '// Bundled Hono + TanStack Start production entry\n',
  },
})

console.log('Built dist/prod-server.mjs')
