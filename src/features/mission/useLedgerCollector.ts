import { useEffect, useRef } from 'react'
import type { AppData, EngineStatus } from '@/model'
import { native, rpc } from '@/lib/native'
import type { WireEvent } from '../chat/conversation'
import type { EngineSession } from './orchestrator'
import { readProjectionBatch } from './brain-monitor'
import { observeLedger, type LedgerReading } from './work-ledger'
import { agentAddress, centerOf } from './agent-center'

/** Passive, bounded observer while the workbench is open; no paid/model requests. */
export function useLedgerCollector(data: AppData | undefined, sessions: EngineSession[], selected: string, engine: EngineStatus, update: (change: (s: AppData) => AppData) => void) {
  const latest = useRef({ data, sessions, selected }); latest.current = { data, sessions, selected }
  const offset = useRef(0)
  useEffect(() => {
    if (!native || engine.status !== 'running' || engine.connected === false) return
    let cancelled = false, busy = false
    const collect = async () => {
      if (busy || !latest.current.data) return
      busy = true
      try {
        const { data: state, sessions: live, selected: focus } = latest.current
        if (!state) return
        const agents = centerOf(state).agents
        const ids = [...new Set([focus, ...(state.workLedger?.messages || []).filter(m => m.phase !== 'ended').map(m => m.sessionId), ...state.missions.map(m => m.sessionId), ...(state.sceneSessions || []).map(b => b.sessionId)])].filter(id => id && (live.some(s => s.sessionId === id && !s.parentSessionId) || agents.some(a => a.sessionId === id && a.parentSessionId)))
        const rest = ids.filter(id => id !== focus)
        const targets = [ids.includes(focus) ? focus : '', ...Array.from({ length: Math.min(5, rest.length) }, (_, i) => rest[(offset.current + i) % rest.length])].filter(Boolean)
        offset.current += 5
        const results = await readProjectionBatch(targets, async sessionId => {
          const agent = agents.find(a => a.sessionId === sessionId)
          const address = agent ? agentAddress(agent) : { kind: 'session', sessionId }
          const events: WireEvent[] = []
          let beforeSeq: number | undefined, throughSeq: number | undefined, partial = false
          const wanted = (state.workLedger?.messages || []).filter(m => m.sessionId === sessionId && m.phase !== 'ended')
          for (let pageNumber = 0; pageNumber < 3 && !cancelled; pageNumber++) {
            const page = await rpc<{ records: { event: WireEvent }[]; hasMore: boolean; cursor: number }>('session/events', { request: { address, maxMessages: 50, turnWindow: { minMessages: 1, minTurns: 1 }, beforeSeq, throughSeq } })
            throughSeq ??= page.cursor
            events.push(...page.records.map(r => r.event))
            partial = page.hasMore
            if (!page.hasMore || !wanted.length || wanted.every(m => events.some(e => e.type === 'user/message' && (e.data.source as { rpcId?: string } | undefined)?.rpcId === m.requestId) || m.turn !== undefined && events.some(e => e.type === 'turn/end' && e.data.turn === m.turn))) break
            const oldest = Math.min(...page.records.map(r => r.event.seq))
            if (!Number.isFinite(oldest) || beforeSeq !== undefined && oldest >= beforeSeq) break
            beforeSeq = oldest
          }
          let queue: LedgerReading['queue'] = null, error: string | undefined
          try { if (!agent?.parentSessionId) queue = (await rpc<{ queue: LedgerReading['queue'] }>('session/state', { request: { sessionId } })).queue }
          catch (e) { error = `队列核对失败：${String(e)}` }
          return { events: [...new Map(events.map(e => [e.seq, e])).values()], queue, partial, error }
        }, 3, () => !cancelled)
        if (cancelled || !results.length) return
        const readings: LedgerReading[] = results.map(r => ({ sessionId: r.id, sceneId: state.missions.find(m => m.sessionId === r.id)?.sceneId || state.sceneSessions?.find(b => b.sessionId === r.id)?.sceneId || '', events: r.value?.events || [], queue: r.value?.queue || null, partial: r.value?.partial ?? true, error: r.error || r.value?.error }))
        update(current => observeLedger(current, readings, new Date().toISOString()))
      } finally { busy = false }
    }
    void collect()
    const timer = setInterval(() => { void collect() }, 8000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [engine.status, engine.connected, engine.generation, update])
}
