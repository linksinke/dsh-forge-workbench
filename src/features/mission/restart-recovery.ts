import type { AppData } from '../../model/index.ts'
import type { WireEvent } from '../chat/conversation.ts'
import { sameDirectory, type EngineRpc, type Persist } from './scene-sessions.ts'
import { messageKey, type LedgerMessage } from './work-ledger.ts'

export interface RecoveryRecord {
  messageId: string; sessionId: string; root: string; status: 'resumed' | 'finished' | 'blocked' | 'prepared'
  requestId?: string; note: string; updatedAt: string
}
export interface RestartRecovery { enabled: boolean; records: RecoveryRecord[] }
export const emptyRestartRecovery = (): RestartRecovery => ({ enabled: true, records: [] })
export function validateRestartRecovery(value: unknown): RestartRecovery {
  if (value === undefined) return emptyRestartRecovery()
  const v = value as RestartRecovery
  if (!v || typeof v.enabled !== 'boolean' || !Array.isArray(v.records) || v.records.length > 2000 || v.records.some(r => !r || !['messageId','sessionId','root','note','updatedAt'].every(k => typeof (r as unknown as Record<string, unknown>)[k] === 'string') || !['resumed','finished','blocked','prepared'].includes(r.status) || r.requestId !== undefined && (typeof r.requestId !== 'string' || !r.requestId) || ['prepared','resumed'].includes(r.status) && !r.requestId) || new Set(v.records.map(r => r.messageId)).size !== v.records.length) throw new Error('任务恢复记录损坏，原数据已保留')
  return v
}
export function restartCandidates(data: AppData): LedgerMessage[] {
  // Capture once at application boot, before observers settle stale pending rows.
  return (data.workLedger?.messages || []).filter(m => m.phase !== 'ended' && (!m.root || m.root === data.portableRoot))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}
type Session = { sessionId: string; cwd?: string; parentSessionId?: string; running: boolean }
type State = { running: boolean; pendingInput: string[]; queue: { rpcId?: string }[] | null }
type Page = { records: { event: WireEvent }[]; hasMore: boolean; cursor: number }
async function readHistory(rpc: EngineRpc, source: LedgerMessage) {
  const events = new Map<number, WireEvent>(); let beforeSeq: number | undefined, cursor: number | undefined
  for (let i = 0; i < 10; i++) {
    const page = await rpc<Page>('session/events', { request: { address: { kind: 'session', sessionId: source.sessionId }, maxMessages: 100, beforeSeq, throughSeq: cursor } })
    cursor ??= page.cursor
    for (const { event } of page.records) events.set(event.seq, event)
    const rows = [...events.values()].sort((a, b) => a.seq - b.seq)
    const entered = rows.find(e => e.type === 'user/message' && ((e.data.source as { rpcId?: string } | undefined)?.rpcId === source.requestId || e.seq === source.entrySeq))
    const start = entered && rows.filter(e => e.type === 'turn/start' && e.seq < entered.seq).at(-1)
    if (!page.hasMore || start) return { events: rows, complete: true, cursor }
    const oldest = Math.min(...page.records.map(r => r.event.seq))
    if (!Number.isFinite(oldest) || beforeSeq !== undefined && oldest >= beforeSeq) break
    beforeSeq = oldest
  }
  return { events: [...events.values()].sort((a, b) => a.seq - b.seq), complete: false, cursor }
}

/** One automatic continuation per durable input, always reconciled before sending. */
export function restartRecoveryService(deps: { current: () => AppData | undefined; persist: Persist; rpc: EngineRpc; send: (message: LedgerMessage) => Promise<void>; uid: () => string; now: () => string }) {
  const active = new Map<string, Promise<string>>()
  return (source: LedgerMessage, live: Session[], isActive = () => true): Promise<string> => {
    const pending = active.get(source.id); if (pending) return pending
    const root = deps.current()?.portableRoot
    const check = () => {
      const data = deps.current()
      if (!isActive() || !data || data.portableRoot !== root || data.restartRecovery?.enabled === false) throw new Error('任务恢复已暂停')
      return data
    }
    const job = (async () => {
      let data = check()
      if (source.root && source.root !== root) return '原程序目录不同，等待人工核对'
      let prior = data.restartRecovery?.records.find(r => r.messageId === source.id)
      if (prior && prior.root !== root) return '恢复记录属于其他程序目录'
      if (prior?.status === 'resumed' || prior?.status === 'finished') return prior.note
      const write = async (status: RecoveryRecord['status'], note: string, requestId = prior?.requestId) => {
        check()
        await deps.persist(state => {
          if (state.portableRoot !== root || state.restartRecovery?.enabled === false) throw new Error('任务恢复已暂停')
          const recovery = state.restartRecovery || emptyRestartRecovery()
          if (recovery.records.length >= 2000 && !recovery.records.some(r => r.messageId === source.id)) throw new Error('恢复记录已满，历史未删除')
          return { ...state, restartRecovery: { ...recovery, records: [...recovery.records.filter(r => r.messageId !== source.id), { messageId: source.id, sessionId: source.sessionId, root: root!, status, requestId, note, updatedAt: deps.now() }] } }
        })
        check(); prior = deps.current()?.restartRecovery?.records.find(r => r.messageId === source.id)
        return note
      }
      const session = live.find(s => s.sessionId === source.sessionId)
      if (!session || session.parentSessionId || !session.cwd) return write('blocked', '原会话不存在或是子任务，未创建替代会话')
      const mission = data.missions.find(m => m.sessionId === source.sessionId && m.requestId === source.requestId)
      const iteration = data.selfIteration?.runs.find(r => r.sessionId === source.sessionId)
      const binding = data.sceneSessions?.find(b => b.sessionId === source.sessionId && b.root === root && b.status === 'verified')
      const expected = mission?.directory || iteration?.directory || binding?.canonicalDirectory || binding?.directory
      if (expected && !sameDirectory(session.cwd, expected)) return write('blocked', '会话工作目录已变化，未跨目录续接')
      if (mission?.status === 'cancelled' || mission?.verification?.status === 'pass') return write('finished', '任务已停止或已核验，无需自动续接')
      const [state, history] = await Promise.all([
        deps.rpc<State>('session/state', { request: { sessionId: source.sessionId } }), readHistory(deps.rpc, source),
      ])
      data = check()
      if (state.running || state.pendingInput.length || state.queue === null || state.queue.length) return '原会话仍在执行、排队或等待输入，已恢复跟踪'
      if (!history.complete) return write('blocked', '历史未覆盖原输入，未猜测或重发')
      if (prior?.requestId) {
        const resumed = history.events.some(e => e.type === 'user/message' && (e.data.source as { rpcId?: string } | undefined)?.rpcId === prior!.requestId)
        const stored = data.workLedger?.messages.find(m => m.requestId === prior!.requestId && m.sessionId === source.sessionId)
        if (resumed || stored && ['accepted','entered','ended'].includes(stored.phase)) return write('resumed', '恢复请求已受理，继续核对原会话')
      }
      const entered = history.events.find(e => e.type === 'user/message' && ((e.data.source as { rpcId?: string } | undefined)?.rpcId === source.requestId || e.seq === source.entrySeq))
      if (!entered) {
        if (source.delivery && ['saved','uncertain'].includes(source.phase)) {
          // The original immutable request ID/payload is used; no new goal is created.
          check(); await deps.send(source)
          return write('finished', '已按原请求恢复待投递消息')
        }
        return write('blocked', '原输入受理状态缺少执行证据，保留标识等待核对')
      }
      if (history.events.some(e => e.type === 'user/message' && e.seq > entered.seq)) return write('finished', '原输入之后已有新输入，未追加过时续接')
      const start = history.events.filter(e => e.type === 'turn/start' && e.seq < entered.seq).at(-1)
      const turn = typeof start?.data.turn === 'number' ? start.data.turn : source.turn
      if (turn === undefined) return write('blocked', '缺少回合开始证据，未关联任意结束事件')
      const end = history.events.find(e => e.type === 'turn/end' && e.seq > entered.seq && e.data.turn === turn)
      const reason = end?.data.reason as { kind?: string; reason?: { kind?: string } } | undefined
      if (reason?.kind === 'completed' || reason?.kind === 'aborted' && reason.reason?.kind !== 'disposed') return write('finished', reason.kind === 'completed' ? '原任务已完成，未再次执行' : '原任务已手动停止，未自动重启')
      let content: { type: 'text'; text: string }[]
      if (end && reason?.kind !== 'aborted') {
        const projection = await deps.rpc<{ values: { conversationContinuation?: unknown } } | null>('session/projections', { request: { sessionId: source.sessionId } })
        check()
        if (typeof projection?.values.conversationContinuation !== 'number' || projection.values.conversationContinuation !== end.seq) return write('blocked', '引擎未允许续接此失败回合，请处理原错误')
        content = []
      } else {
        content = [{ type: 'text', text: '程序上次退出时，此任务尚未完成。请在原会话和原工作目录继续原有目标：先核对已有文件、任务进度和最后工具的实际结果，再推进剩余步骤。不要从头重复执行；结果未知的付款、发送、发布、删除等操作先核对，不能重复尝试。需要用户输入或授权时明确等待。原任务范围不变，完成后报告实际产物与验证结果。' }]
      }
      const requestId = prior?.requestId || deps.uid()
      await write('prepared', '恢复请求已保存，等待核对后投递', requestId)
      const fresh = await deps.rpc<State>('session/state', { request: { sessionId: source.sessionId } })
      check()
      if (fresh.running || fresh.pendingInput.length || fresh.queue === null || fresh.queue.length) return '原会话状态已变化，恢复请求暂未投递'
      const tip = await deps.rpc<Page>('session/events', { request: { address: { kind: 'session', sessionId: source.sessionId }, maxMessages: 1 } })
      check()
      if (tip.cursor !== history.cursor) return '原会话已出现新事件，未追加过时续接'
      const message: LedgerMessage = { id: messageKey(source.sessionId, requestId), sessionId: source.sessionId, requestId, sceneId: source.sceneId, root, text: content[0]?.text || '', source: 'workbench', phase: 'saved', createdAt: deps.now(), updatedAt: deps.now(), delivery: { method: 'session/prompt', args: { request: { sessionId: source.sessionId, requestId, mode: 'queue', content, clientTimeZone: 'Asia/Shanghai' } } } }
      await deps.persist(current => {
        check()
        return { ...current, missions: current.missions.map(m => m.id === mission?.id && m.requestId === source.requestId ? { ...m, requestId, status: 'queued', inputKind: content.length ? 'followup' : 'continuation', verification: undefined, lastError: undefined, updatedAt: deps.now(), attempts: [...(m.attempts || []), { requestId: m.requestId, status: m.status, endedAt: deps.now(), lastError: m.lastError, verification: m.verification }] } : m) }
      })
      const latest = check().missions.find(m => m.id === mission?.id)
      if (latest && (latest.status === 'cancelled' || latest.requestId !== requestId)) return write('finished', '任务已停止或已转入新请求，未继续投递')
      check(); await deps.send(message)
      return write('resumed', '已在原会话自动续接上次未完成任务', requestId)
    })().finally(() => active.delete(source.id))
    active.set(source.id, job); return job
  }
}
