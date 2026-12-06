import { call, rpc, subscribe } from '../../lib/native'
import { uid } from '../../model'
import { createExtensionManager, type ManagedMcp, type ConnectorState } from './extension-manager'

async function firstSnapshot<T>(method: string, accepts: (frame: unknown) => boolean): Promise<T | undefined> {
  return new Promise(resolve => {
    let disposed = false, off: (() => void) | undefined
    const done = (value?: T) => { if (disposed) return; disposed = true; clearTimeout(timer); off?.(); resolve(value) }
    const timer = setTimeout(() => done(), 4000)
    void subscribe(method, {}, frame => { if (accepts(frame)) done(frame as T) }).then(dispose => { off = dispose; if (disposed) dispose() }).catch(() => done())
  })
}

export const extensionManager = createExtensionManager({
  vault: (action, input = {}) => call('extension_library', { action, input }), rpc, uid,
  openPath: path => call<void>('open_path', { path }),
  epoch: async () => { const status = await call<{ pid?: number; generation?: number }>('engine_status'); return `${status.pid || 'unknown'}:${status.generation || 0}` },
  readMcp: () => firstSnapshot<ManagedMcp[]>('mcpManager/watch', Array.isArray),
  readConnectors: async () => {
    const value = await firstSnapshot<{ available: boolean; revision?: string; servers?: { id: string; name: string; state: string }[] }>('connectors/watchServers', frame => !!frame && typeof frame === 'object' && 'available' in frame)
    return value && { ...value, servers: value.servers?.map(server => ({ id: server.id, name: server.name, enabled: server.state !== 'off' })) } as ConnectorState | undefined
  },
})
