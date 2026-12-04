import type { AppData } from '../../model/index.ts'
import type { WireEvent } from '../chat/conversation.ts'
import { reportRule } from './report-routing.ts'
import { sameDirectory, type EngineRpc, type Persist } from './scene-sessions.ts'

/** Application-owned links only; transcripts remain in the official engine. */
export interface SessionRound {
  id: string
  root: string
  sceneId: string
  parentSessionId: string
  sessionId?: string
  atSeq: number
  status: 'reserved' | 'uncertain' | 'ready'
  createdAt: string
}
interface PassiveState { cursor: number; running: boolean; queue: unknown[] | null; pendingInput: unknown[] }
interface Projection { kind: string; asOfSeq: number; values: { inbox?: { 'next-turn': unknown[]; 'next-step': unknown[] }; turnBoundary?: { openTurnStartSeq: number | null } } }
interface Page { records: { event: WireEvent }[]; hasMore: boolean; cursor: number }
const uncertainMessage = '新一轮创建结果待核对，已停止重复创建。请在官方会话列表核对；原会话与历史仍保留。'

export function roundChain(data: Pick<AppData, 'sessionRounds' | 'portableRoot'>, sessionId: string): string[] {
  const links = (data.sessionRounds || []).filter(r => r.root === data.portableRoot && r.status === 'ready' && r.sessionId)
  let first = sessionId
  const seen = new Set<string>()
  while (!seen.has(first)) {
    seen.add(first)
    const parent = links.find(r => r.sessionId === first)?.parentSessionId
    if (!parent) break
    first = parent
  }
  const chain = [first]
  while (true) {
    const next = links.find(r => r.parentSessionId === chain[chain.length - 1])?.sessionId
    if (!next || chain.includes(next)) break
    chain.push(next)
  }
  return chain
}

/** Fork is non-idempotent. Persist uncertainty BEFORE calling it; never blindly retry. */
export function sessionRoundService(current: () => AppData | undefined, persist: Persist, rpc: EngineRpc, uid: () => string) {
  const active = new Map<string, Promise<{ sessionId: string }>>()
  const received = new Map<string, string>()
  return (sceneId: string, parentSessionId: string): Promise<{ sessionId: string }> => {
    const snapshot = current()
    if (!snapshot || !parentSessionId) return Promise.reject(new Error('请先选择要继续的会话'))
    const root = snapshot.portableRoot, key = JSON.stringify([root, parentSessionId])
    const pending = active.get(key)
    if (pending) return pending
    const guard = (data = current(), inputs = true) => {
      if (!data || data.portableRoot !== root || !data.scenes.some(s => s.id === sceneId)) throw new Error('工作台或场景已改变，请返回原会话核对')
      if (inputs && data.workLedger?.messages.some(m => m.sessionId === parentSessionId && (!m.root || m.root === root) && ['saved', 'uncertain', 'accepted'].includes(m.phase))) throw new Error('当前还有待投递或待核对的消息，请先在“消息与问题”中处理')
    }
    const readIdle = async () => {
      const state = await rpc<PassiveState>('session/state', { request: { sessionId: parentSessionId } })
      if (state.running || state.queue?.length || state.pendingInput?.length) throw new Error('当前会话仍在执行、排队或等待输入，请处理完后再开始新一轮')
      if (!Number.isSafeInteger(state.cursor) || state.cursor < 0 || !Array.isArray(state.pendingInput)) throw new Error('当前会话状态尚未核对，暂不接管')
      return state
    }
    const job = (async () => {
      guard(current(), false)
      let link = current()!.sessionRounds?.find(r => r.root === root && r.parentSessionId === parentSessionId)
      if (link?.status === 'ready' && link.sessionId) return { sessionId: link.sessionId }
      guard()
      if (link?.status === 'uncertain' && !link.sessionId && !received.has(link.id)) throw new Error(uncertainMessage)
      const source = await readIdle()
      const projection = await rpc<Projection | null>('session/projections', { request: { sessionId: parentSessionId } })
      const inbox = projection?.values.inbox, boundary = projection?.values.turnBoundary
      if (projection?.kind !== 'sequenced' || projection.asOfSeq !== source.cursor || !inbox || !Array.isArray(inbox['next-turn']) || !Array.isArray(inbox['next-step']) || !boundary || boundary.openTurnStartSeq !== null) throw new Error('历史或队列尚未完整核对，请先打开原会话完成恢复后重试')
      if (inbox['next-turn'].length || inbox['next-step'].length) throw new Error('原会话还有待执行消息，请先处理队列再开始新一轮')
      // Read only the tail needed to reject interrupted claims and unconsumed messages.
      // Pagination has no silent page cap and never stores message bodies in app metadata.
      let beforeSeq: number | undefined, closed = false
      while (!closed) {
        const page = await rpc<Page>('session/events', { request: { address: { kind: 'session', sessionId: parentSessionId }, throughSeq: source.cursor, beforeSeq, maxMessages: 50 } })
        const events = page.records.map(r => r.event).sort((a, b) => b.seq - a.seq)
        for (const event of events) {
          if (event.type === 'turn/end') {
            if ((event.data.reason as { kind?: string } | undefined)?.kind === 'interrupted') throw new Error('上一轮被中断，请先在原会话核对执行结果再接管')
            closed = true; break
          }
          if (event.type === 'turn/start' || event.type === 'user/message' && event.surfaceOp === 'append') throw new Error('当前还有尚未结束的输入，请先在原会话处理')
        }
        if (closed) break
        const oldest = events.at(-1)?.seq
        if (!page.hasMore) throw new Error('当前会话还没有已结束的轮次，请先完成一次对话')
        if (oldest === undefined || beforeSeq !== undefined && oldest >= beforeSeq) throw new Error('历史分页未能推进，暂不接管')
        beforeSeq = oldest
      }
      const listing = await rpc<{ items: { sessionId: string; cwd?: string; origin?: string }[] }>('session/list', { _request: {} })
      const parent = listing.items.find(s => s.sessionId === parentSessionId)
      if (!parent?.cwd || parent.origin === 'subagent') throw new Error('请从普通对话发起新一轮；任务分支需由原主控管理')
      if (link && link.status !== 'reserved' && link.atSeq !== source.cursor) throw new Error('接管期间原会话新增了消息，已保留关联记录，请先核对两轮历史')
      if (link?.status === 'reserved') link = { ...link, atSeq: source.cursor }
      link ||= { id: uid(), root, sceneId, parentSessionId, atSeq: source.cursor, status: 'reserved', createdAt: new Date().toISOString() }
      const save = async (next: SessionRound, finish = false, claim = false) => {
        await persist(data => {
          guard(data)
          const existing = data.sessionRounds?.find(r => r.root === root && r.parentSessionId === parentSessionId)
          if (existing && existing.id !== next.id) throw new Error('此会话已有接管记录，请刷新后核对')
          if (claim && (!existing || existing.status !== 'reserved' || existing.sessionId)) throw new Error('此会话正在接管或结果待核对，请勿重复创建')
          let updated = { ...data, sessionRounds: [...(data.sessionRounds || []).filter(r => r.id !== next.id), next] }
          if (finish && next.sessionId && data.agentCenter && !data.agentCenter.reporting?.some(r => r.sessionId === next.sessionId)) {
            const rule = reportRule(data.agentCenter, parentSessionId)
            updated = { ...updated, agentCenter: { ...data.agentCenter, reporting: [...(data.agentCenter.reporting || []), { ...rule, sessionId: next.sessionId, since: next.createdAt }] } }
          }
          return updated
        })
      }
      if (!current()!.sessionRounds?.some(r => r.id === link!.id && r.atSeq === link!.atSeq)) await save(link)
      const latest = await readIdle(); guard()
      if (latest.cursor !== source.cursor) throw new Error('原会话刚刚新增了消息，请核对后重试')
      let childId = link.sessionId || received.get(link.id)
      if (!childId) {
        link = { ...link, status: 'uncertain' }
        await save(link, false, true)
        try {
          const result = await rpc<{ sessionId: string }>('session/fork', { request: { sessionId: parentSessionId, atSeq: source.cursor, allowMigration: false } })
          if (!result.sessionId || result.sessionId === parentSessionId) throw new Error(uncertainMessage)
          childId = result.sessionId
          received.set(link.id, childId)
        } catch { throw new Error(uncertainMessage) }
      }
      link = { ...link, sessionId: childId, status: 'uncertain' }
      await save(link) // retain returned identity even when verification fails
      const [children, inherited] = await Promise.all([
        rpc<{ items: { sessionId: string; cwd?: string }[] }>('session/list', { _request: {} }),
        rpc<Page>('session/events', { request: { address: { kind: 'session', sessionId: childId }, throughSeq: source.cursor + 1, beforeSeq: source.cursor + 2, maxMessages: 1 } }),
      ])
      const child = children.items.find(s => s.sessionId === childId)
      if (!child?.cwd || !sameDirectory(parent.cwd, child.cwd) || !inherited.records.some(r => r.event.seq === source.cursor + 1 && r.event.type === 'session/end-seed' && r.event.data.inherited === true)) throw new Error('新一轮已创建，历史继承或目录仍待核对；再次点击只核对已有会话')
      const after = await readIdle(); guard()
      if (after.cursor !== source.cursor) throw new Error('接管期间原会话新增了消息，已保留新一轮标识，请先核对历史')
      await save({ ...link, status: 'ready' }, true)
      received.delete(link.id)
      return { sessionId: childId }
    })().finally(() => active.delete(key))
    active.set(key, job)
    return job
  }
}

export function validateSessionRounds(value: unknown): SessionRound[] {
  if (value === undefined) return []
  const fail = () => { throw new Error('对话轮次关联损坏，原数据已保留') }
  if (!Array.isArray(value)) return fail()
  const ids = new Set<string>(), parents = new Set<string>(), children = new Set<string>()
  for (const r of value) {
    if (!r || ['id', 'root', 'sceneId', 'parentSessionId', 'createdAt'].some(k => typeof r[k] !== 'string' || !r[k]) || !Number.isFinite(Date.parse(r.createdAt)) || !Number.isSafeInteger(r.atSeq) || r.atSeq < 0 || !['reserved', 'uncertain', 'ready'].includes(r.status) || r.sessionId !== undefined && (typeof r.sessionId !== 'string' || !r.sessionId || r.sessionId === r.parentSessionId) || r.status === 'ready' && !r.sessionId) return fail()
    const parentKey = JSON.stringify([r.root, r.parentSessionId]), childKey = JSON.stringify([r.root, r.sessionId])
    if (ids.has(r.id) || parents.has(parentKey) || r.sessionId && children.has(childKey)) return fail()
    ids.add(r.id); parents.add(parentKey); if (r.sessionId) children.add(childKey)
  }
  for (const r of value) {
    const seen = new Set<string>([r.parentSessionId]); let id = r.sessionId
    while (id) {
      if (seen.has(id)) return fail()
      seen.add(id); id = value.find(other => other.root === r.root && other.parentSessionId === id)?.sessionId
    }
  }
  return value
}
