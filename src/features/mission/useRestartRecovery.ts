import { useEffect, useMemo, useRef } from 'react'
import { call, native, rpc } from '../../lib/native'
import { now, uid, type AppData, type EngineStatus } from '../../model'
import type { WorkTracking } from './WorkTracking'
import type { EngineSession } from './orchestrator'
import { restartCandidates, restartRecoveryService } from './restart-recovery'
import { iterationService, type PreparedIteration } from '../self-iteration/self-iteration'

/** Startup reconciliation is independent of the currently visible page. */
export function useRestartRecovery(data: AppData | undefined, sessions: EngineSession[], loaded: boolean, engine: EngineStatus, tracking: WorkTracking, report: (text: string) => void) {
  const initial = useRef<{ root: string; candidates: ReturnType<typeof restartCandidates>; iterations: string[] } | undefined>(undefined)
  if (data && initial.current?.root !== data.portableRoot) initial.current = { root: data.portableRoot, candidates: restartCandidates(data), iterations: (data.selfIteration?.runs || []).filter(run => !data.workLedger?.messages.some(m => m.sessionId === run.sessionId)).map(run => run.id) }
  const latest = useRef({ sessions, engine }); latest.current = { sessions, engine }
  const recover = useMemo(() => restartRecoveryService({ current: tracking.current, persist: tracking.persist, rpc, send: tracking.send, now, uid }), [tracking])
  const prepare = useMemo(() => iterationService({ current: tracking.current, persist: tracking.persist, rpc, send: tracking.send,
    prepare: run => call<PreparedIteration>('self_iteration', { action: 'prepare', project: run.project, runId: run.id, goal: run.goal, mode: run.mode }),
  }), [tracking])
  useEffect(() => {
    if (!native || !loaded || engine.status !== 'running' || engine.connected === false || !initial.current || data?.restartRecovery?.enabled === false) return
    const boot = initial.current, generation = engine.generation, pid = engine.pid
    let disposed = false, busy = false
    const handled = new Set<string>(), attempts = new Map<string, number>()
    const active = () => !disposed && tracking.current()?.portableRoot === boot.root && tracking.current()?.restartRecovery?.enabled !== false && latest.current.engine.status === 'running' && latest.current.engine.connected !== false && latest.current.engine.generation === generation && latest.current.engine.pid === pid
    const tick = async () => {
      if (busy || !active()) return
      busy = true
      try {
        const jobs = [...boot.candidates.map(message => ({ id: message.id, run: () => recover(message, latest.current.sessions, active) })), ...boot.iterations.map(id => ({ id: `iteration:${id}`, run: async () => {
          if (!active()) throw new Error('连接已改变，准备尚未继续')
          await prepare(id)
          return '已按原标识恢复自我研发任务准备'
        } }))].filter(job => !handled.has(job.id) && (attempts.get(job.id) || 0) < 3).slice(0, 3)
        for (const job of jobs) {
          if (!active()) break
          attempts.set(job.id, (attempts.get(job.id) || 0) + 1)
          try {
            const note = await job.run()
            if (!active()) break
            handled.add(job.id)
            if (/已在原会话|已按原/.test(note)) report(note)
          } catch {
            if (active() && attempts.get(job.id) === 3) report('部分上次任务暂未恢复，请在设置的任务恢复记录中核对；原任务和请求标识已保留')
          }
        }
      } finally { busy = false }
    }
    void tick()
    const timer = setInterval(() => { void tick() }, 8000)
    const retry = () => { handled.clear(); attempts.clear(); void tick() }
    window.addEventListener('forge:recovery-review', retry)
    return () => { disposed = true; clearInterval(timer); window.removeEventListener('forge:recovery-review', retry) }
  }, [loaded, engine.status, engine.connected, engine.generation, engine.pid, data?.portableRoot, data?.restartRecovery?.enabled, recover, prepare, tracking, report])
}
