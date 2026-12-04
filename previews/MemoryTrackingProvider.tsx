import { useMemo, useRef, type ReactNode } from 'react'
import { WorkTrackingContext } from '../src/features/mission/WorkTracking'
import type { AppData } from '../src/model/index'

/** Preview-only adapter: memory state, never native RPC or business storage. */
export function MemoryTrackingProvider({ data, update, children }: { data: AppData; update: (change: (state: AppData) => AppData) => void; children: ReactNode }) {
  const current = useRef(data); current.current = data
  const updater = useRef(update); updater.current = update
  const value = useMemo(() => ({ current: () => current.current, persist: async (change: (state: AppData) => AppData) => { const next = change(current.current); current.current = next; updater.current(() => next) }, createSession: async (): Promise<{ sessionId: string }> => { throw new Error('内存夹具不创建真实会话') }, send: async () => { throw new Error('内存夹具不向引擎发送消息') } }), [])
  return <WorkTrackingContext.Provider value={{ ...value, nextRound: async () => { throw new Error('内存夹具不接管真实会话') } }}>{children}</WorkTrackingContext.Provider>
}
