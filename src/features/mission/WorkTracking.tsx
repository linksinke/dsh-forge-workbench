import { createContext, useContext, useMemo } from 'react'
import { rpc } from '@/lib/native'
import { uid, type AppData } from '@/model'
import { sceneSessionService, type Persist } from './scene-sessions'
import { ledgerSender, type LedgerMessage } from './work-ledger'
import { sessionRoundService } from './session-rounds'

export function useWorkTracking(current: () => AppData | undefined, persist: Persist) {
  return useMemo(() => ({ createSession: sceneSessionService(current, persist, rpc, uid), nextRound: sessionRoundService(current, persist, rpc, uid), send: ledgerSender(current, persist, rpc), current, persist }), [current, persist])
}
export interface WorkTracking {
  createSession: (sceneId: string, directory?: string, reservedId?: string) => Promise<{ sessionId: string }>
  nextRound: (sceneId: string, parentSessionId: string) => Promise<{ sessionId: string }>
  send: (message: LedgerMessage) => Promise<void>
  current: () => AppData | undefined
  persist: Persist
}
export const WorkTrackingContext = createContext<WorkTracking | undefined>(undefined)
export function useTracking() {
  const value = useContext(WorkTrackingContext)
  if (!value) throw new Error('消息与场景服务尚未装配')
  return value
}
