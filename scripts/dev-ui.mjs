import { resolve } from 'node:path'
import { createServer } from 'vite'

const root = resolve(import.meta.dirname, '..')
const virtualExternalExtensions = '\0dsh-ui-preview-external-extensions'

const server = await createServer({
  configFile: resolve(root, 'vite.config.ts'),
  plugins: [{
    name: 'dsh-ui-preview-boundary',
    enforce: 'pre',
    resolveId(source, importer) {
      const owner = importer?.replaceAll('\\', '/') || ''
      if (source === './ExternalExtensions' && owner.endsWith('/src/features/system/EngineExtensions.tsx')) {
        return virtualExternalExtensions
      }
    },
    load(id) {
      if (id === virtualExternalExtensions) return 'export function ExternalExtensions(){ return null }'
    },
  }],
})

await server.listen()
server.printUrls()

const close = async () => {
  await server.close()
  process.exit(0)
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
