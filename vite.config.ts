import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const root = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, 'VITE_DSH_')
  const contract = JSON.parse(readFileSync(path.resolve(root, 'integrations/portable-layout.json'), 'utf8')) as { paths: Record<string, unknown> }
  for (const variable of ['VITE_DSH_WORKSPACE_PATH_KEY', 'VITE_DSH_SCENES_PATH_KEY', 'VITE_DSH_PROJECTS_PATH_KEY']) {
    const key = env[variable]
    if (!key || !Array.isArray(contract.paths[key])) throw new Error(`${variable} 必须引用 portable-layout.json 中的路径逻辑键`)
  }
  if (!env.VITE_DSH_PREVIEW_ROOT || env.VITE_DSH_PREVIEW_ROOT.split(/[\\/]/).includes('..')) {
    throw new Error('VITE_DSH_PREVIEW_ROOT 必须是无上级跳转的合成预览根')
  }
  return {
    plugins: [react(), { name: 'forge-development-identity', configureServer(server) {
      const identity = createHash('sha256').update(process.platform === 'win32' ? root.replaceAll('\\', '/').toLowerCase() : root).digest('hex')
      server.middlewares.use((_request, response, next) => { response.setHeader('X-DSH-Forge-Source', identity); next() })
    } }],
    clearScreen: false,
    resolve: {
      alias: {
        '@': path.resolve(root, 'src'),
      },
    },
    server: { host: '127.0.0.1', port: 1420, strictPort: true },
    build: { target: 'es2022', outDir: 'dist' },
  }
})
