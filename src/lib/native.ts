import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import type { Bootstrap, EngineStatus } from '@/model'

export const native = isTauri()
export const call = <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
  if (!native) return Promise.reject(new Error('此操作需要打开 DSH Forge 桌面程序'))
  return invoke<T>(command, args)
}
export const bootstrap = () => call<Bootstrap>('bootstrap')
export const engineStatus = () => call<EngineStatus>('engine_status')
export const rpc = <T = unknown>(method: string, args: Record<string, unknown> = {}) => call<T>('engine_rpc', { method, args })
export async function subscribe(method: string, args: Record<string, unknown>, callback: (event: unknown) => void) {
  const channel = new Channel<unknown>()
  channel.onmessage = event => {
    const frame = event as { type?: string; value?: unknown }
    callback(frame?.type === 'item' ? frame.value : event)
  }
  const id = await call<string>('engine_subscribe', { method, args, onEvent: channel })
  return () => { void call('engine_unsubscribe', { subscriptionId: id }).catch(() => undefined) }
}
