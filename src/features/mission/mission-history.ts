import type { WireEvent } from '../chat/conversation.ts'
import type { Mission } from '../../model/index.ts'

export interface HistoryPage { records: { event: WireEvent }[]; hasMore: boolean; cursor: number }
type ReadHistory = (method: string, args: Record<string, unknown>) => Promise<HistoryPage>

export async function missionHistory(read: ReadHistory, mission: Mission): Promise<{ records: { event: WireEvent }[]; complete: boolean }> {
  const records = new Map<number, { event: WireEvent }>()
  let beforeSeq: number | undefined
  let throughSeq: number | undefined
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await read('session/events', { request: { address: { kind: 'session', sessionId: mission.sessionId }, maxMessages: 100, beforeSeq, throughSeq } })
    throughSeq ??= page.cursor
    for (const record of page.records) records.set(record.event.seq, record)
    const ordered = [...records.values()].sort((a, b) => a.event.seq - b.event.seq)
    const entered = ordered.find(record => record.event.type === 'user/message' && (record.event.data.source as { rpcId?: string } | undefined)?.rpcId === mission.requestId)
    const start = entered && ordered.find(record => record.event.type === 'turn/start' && record.event.seq < entered.event.seq)
    if (!page.hasMore || start) return { records: ordered, complete: true }
    const oldest = page.records.reduce((minimum, record) => Math.min(minimum, record.event.seq), Infinity)
    if (!Number.isFinite(oldest) || (beforeSeq !== undefined && oldest >= beforeSeq)) break
    beforeSeq = oldest
  }
  return { records: [...records.values()].sort((a, b) => a.event.seq - b.event.seq), complete: false }
}
