import type { AppData } from '../../model/index.ts'
import { contentText, type WireEvent } from '../chat/conversation.ts'
import type { EngineRpc, Persist } from './scene-sessions.ts'

export type MessagePhase = 'saved' | 'uncertain' | 'accepted' | 'entered' | 'ended'
export interface LedgerDelivery { method: string; args: Record<string, unknown> }
export interface LedgerMessage {
  id: string
  sessionId: string
  requestId: string
  sceneId: string
  text: string
  source: 'workbench' | 'official'
  root?: string
  phase: MessagePhase
  createdAt: string
  updatedAt: string
  delivery?: LedgerDelivery
  entrySeq?: number
  turn?: number
  endSeq?: number
  endReason?: string
  answerSeq?: number
  error?: string
}
export interface LedgerIssue { id: string; messageId: string; title: string; state: 'open' | 'done'; evidence: string; updatedAt: string }
export interface LedgerObservation { sessionId: string; checkedAt: string; error?: string; partial: boolean; turn?: number; startSeq?: number; endSeq?: number }
export interface WorkLedger { messages: LedgerMessage[]; issues: LedgerIssue[]; observations: LedgerObservation[] }
export const emptyLedger = (): WorkLedger => ({ messages: [], issues: [], observations: [] })
export const messageKey = (sessionId: string, requestId: string) => JSON.stringify([sessionId, requestId])
export const messagePhases: Record<MessagePhase, string> = { saved: '已保存 · 待投递', uncertain: '投递结果待核对', accepted: '已受理 · 待执行证据', entered: '已进入会话', ended: '本轮已结束' }

function validDelivery(message: LedgerMessage): boolean {
  if (!message.delivery) return true
  const { method, args } = message.delivery
  const request = args?.request as Record<string, unknown> | undefined
  return !!request && request.requestId === message.requestId && Array.isArray(request.content) && (method === 'session/prompt' ? request.sessionId === message.sessionId && request.mode === 'queue' : method === 'subagents/prompt' && request.childSessionId === message.sessionId && request.delivery === 'queue')
}

export function prepareMessage(data: AppData, message: LedgerMessage): AppData {
  const ledger = data.workLedger || emptyLedger()
  if (!validDelivery(message) || message.id !== messageKey(message.sessionId, message.requestId)) throw new Error('消息投递目标或请求标识不一致，未发送')
  const exists = ledger.messages.find(m => m.id === message.id)
  if (exists) {
    if (exists.text !== message.text || JSON.stringify(exists.delivery) !== JSON.stringify(message.delivery)) throw new Error('同一请求标识的内容已经改变，请创建新消息')
    return data
  }
  // Do not silently evict unanswered messages when the local snapshot fills up.
  if (ledger.messages.length >= 2000) throw new Error('消息账已达 2000 条，请先整理归档；当前输入未投递')
  return { ...data, workLedger: { ...ledger, messages: [...ledger.messages, { ...message, root: message.root || data.portableRoot }], issues: [...ledger.issues, { id: `${message.id}:goal`, messageId: message.id, title: message.text.slice(0, 240) || '继续完成上轮工作', state: 'open', evidence: '', updatedAt: message.createdAt }] } }
}

export function patchMessage(data: AppData, id: string, values: Partial<LedgerMessage>): AppData {
  const ledger = data.workLedger
  if (!ledger) return data
  const rank: Record<MessagePhase, number> = { saved: 0, uncertain: 0, accepted: 1, entered: 2, ended: 3 }
  let changed = false
  const messages = ledger.messages.map(m => {
    if (m.id !== id) return m
    const fields = Object.fromEntries(Object.entries(values).filter(([key, value]) => key !== 'updatedAt' && (value !== undefined || key === 'error')))
    const next = { ...m, ...fields, phase: values.phase && rank[values.phase] >= rank[m.phase] ? values.phase : m.phase }
    if (JSON.stringify(next) === JSON.stringify(m)) return m
    changed = true
    return { ...next, updatedAt: values.updatedAt || m.updatedAt }
  })
  return changed ? { ...data, workLedger: { ...ledger, messages } } : data
}

/** Same request + exact payload on retry; saving failure must never send. */
export function ledgerSender(current: () => AppData | undefined, persist: Persist, rpc: EngineRpc) {
  const active = new Map<string, Promise<void>>()
  return (message: LedgerMessage): Promise<void> => {
    const previous = active.get(message.id)
    if (previous) return previous
    const job = (async () => {
      const root = current()?.portableRoot
      await persist(data => prepareMessage(data, message))
      const stored = current()?.workLedger?.messages.find(m => m.id === message.id)
      if (!stored?.delivery) throw new Error('输入尚未完整保存，不能投递')
      if (current()?.portableRoot !== root || stored.root !== root) throw new Error('工作台目录已迁移，请核对原会话后新建消息；旧输入未重放')
      if (['accepted', 'entered', 'ended'].includes(stored.phase)) return
      try {
        await rpc(stored.delivery.method, stored.delivery.args)
      } catch (error) {
        await persist(data => patchMessage(data, message.id, { phase: 'uncertain', updatedAt: new Date().toISOString(), error: String(error) }))
        throw error
      }
      await persist(data => patchMessage(data, message.id, { phase: 'accepted', updatedAt: new Date().toISOString(), error: undefined }))
    })().finally(() => active.delete(message.id))
    active.set(message.id, job)
    return job
  }
}

export interface LedgerReading { sessionId: string; sceneId: string; events: WireEvent[]; queue: { rpcId?: string }[] | null; partial: boolean; error?: string }
/** Read only authoritative user origins. A round ending never resolves an issue. */
export function observeLedger(data: AppData, readings: LedgerReading[], at: string): AppData {
  const before = data.workLedger || emptyLedger()
  let next = data
  const anchors = new Map(before.observations.map(o => [o.sessionId, o]))
  for (const reading of readings) {
    const events = [...reading.events].sort((a, b) => a.seq - b.seq)
    const prior = anchors.get(reading.sessionId)
    for (const event of events) {
      const source = event.data.source as { kind?: string; rpcId?: string } | undefined
      if (event.type !== 'user/message' || source?.kind !== 'user' || event.surfaceOp) continue
      const requestId = source.rpcId || `event:${event.seq}`
      const id = messageKey(reading.sessionId, requestId)
      if (!(next.workLedger || before).messages.some(m => m.id === id)) {
        if ((next.workLedger || before).messages.length >= 2000) continue
        const date = new Date(event.time)
        next = prepareMessage(next, { id, requestId, sessionId: reading.sessionId, sceneId: reading.sceneId, text: contentText(event.data.content).slice(0, 32000) || (Array.isArray(event.data.content) && event.data.content.length ? '非文本输入，详见原会话' : ''), source: 'official', phase: 'entered', createdAt: Number.isFinite(date.getTime()) ? date.toISOString() : at, updatedAt: at })
      }
      const start = events.filter(e => e.type === 'turn/start' && e.seq < event.seq).at(-1)
      // Missing turn start is a history gap, not evidence linking to an arbitrary later end.
      const storedTurn = (next.workLedger || before).messages.find(m => m.id === id)?.turn
      const liveTurn = prior?.startSeq !== undefined && prior.startSeq < event.seq && (prior.endSeq === undefined || prior.endSeq > event.seq) ? prior.turn : undefined
      const turn = typeof start?.data.turn === 'number' ? start.data.turn : storedTurn ?? liveTurn
      const end = turn === undefined ? undefined : events.find(e => e.type === 'turn/end' && e.seq > event.seq && e.data.turn === turn)
      const answer = turn === undefined ? undefined : events.find(e => e.type === 'assistant/message' && e.data.turn === turn && e.seq > event.seq)
      next = patchMessage(next, id, { phase: end ? 'ended' : 'entered', entrySeq: event.seq, turn, endSeq: end?.seq, endReason: (end?.data.reason as { kind?: string } | undefined)?.kind, answerSeq: answer?.seq, error: undefined, updatedAt: at })
    }
    // Later windows may include the end but omit the original user message.
    for (const message of (next.workLedger || before).messages.filter(m => m.sessionId === reading.sessionId && m.turn !== undefined)) {
      const end = events.find(e => e.type === 'turn/end' && e.data.turn === message.turn && e.seq > (message.entrySeq || 0))
      const answer = events.find(e => e.type === 'assistant/message' && e.data.turn === message.turn && e.seq > (message.entrySeq || 0))
      if (end || answer) next = patchMessage(next, message.id, { phase: end ? 'ended' : message.phase, endSeq: end?.seq, endReason: (end?.data.reason as { kind?: string } | undefined)?.kind, answerSeq: message.answerSeq ?? answer?.seq, updatedAt: at })
    }
    for (const queued of reading.queue || []) {
      if (!queued.rpcId) continue
      const id = messageKey(reading.sessionId, queued.rpcId)
      if ((next.workLedger || before).messages.some(m => m.id === id && ['saved', 'uncertain'].includes(m.phase))) next = patchMessage(next, id, { phase: 'accepted', updatedAt: at, error: undefined })
    }
    const lastStart = events.filter(e => e.type === 'turn/start' && typeof e.data.turn === 'number').at(-1)
    const startSeq = lastStart && lastStart.seq > (prior?.startSeq ?? -1) ? lastStart.seq : prior?.startSeq
    const turn = startSeq === lastStart?.seq ? lastStart?.data.turn as number : prior?.turn
    const endSeq = events.find(e => e.type === 'turn/end' && e.data.turn === turn)?.seq ?? (turn === prior?.turn ? prior?.endSeq : undefined)
    anchors.set(reading.sessionId, { sessionId: reading.sessionId, checkedAt: at, partial: reading.partial, error: reading.error, startSeq, turn, endSeq })
  }
  const ledger = next.workLedger || before
  const observations = [...ledger.observations.filter(o => !readings.some(r => r.sessionId === o.sessionId)), ...readings.map(r => anchors.get(r.sessionId)!)].slice(-100)
  return { ...next, workLedger: { ...ledger, observations } }
}

export function resolveIssue(data: AppData, issueId: string, evidence: string): AppData {
  if (!evidence.trim()) throw new Error('请填写答复或产物的证据位置后再标记解决')
  const ledger = data.workLedger || emptyLedger()
  return { ...data, workLedger: { ...ledger, issues: ledger.issues.map(i => i.id === issueId ? { ...i, state: 'done', evidence: evidence.trim(), updatedAt: new Date().toISOString() } : i) } }
}

export function validateWorkLedger(value: unknown): WorkLedger {
  if (value === undefined) return emptyLedger()
  const v = value as WorkLedger
  const strings = (o: unknown, keys: string[]) => !!o && typeof o === 'object' && keys.every(k => typeof (o as Record<string, unknown>)[k] === 'string')
  const optional = (o: object, stringKeys: string[], numberKeys: string[]) => stringKeys.every(k => (o as Record<string, unknown>)[k] === undefined || typeof (o as Record<string, unknown>)[k] === 'string') && numberKeys.every(k => { const v = (o as Record<string, unknown>)[k]; return v === undefined || typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 })
  if (!v || !Array.isArray(v.messages) || !Array.isArray(v.issues) || !Array.isArray(v.observations) ||
    v.messages.some(m => !strings(m, ['id', 'sessionId', 'requestId', 'sceneId', 'text', 'createdAt', 'updatedAt']) || !Object.hasOwn(messagePhases, m.phase) || !['workbench', 'official'].includes(m.source) || m.id !== messageKey(m.sessionId, m.requestId) || !validDelivery(m) || !optional(m, ['root', 'error', 'endReason'], ['entrySeq', 'turn', 'endSeq', 'answerSeq'])) ||
    v.issues.some(i => !strings(i, ['id', 'messageId', 'title', 'evidence', 'updatedAt']) || !['open', 'done'].includes(i.state) || !v.messages.some(m => m.id === i.messageId)) ||
    v.observations.some(o => !strings(o, ['sessionId', 'checkedAt']) || typeof o.partial !== 'boolean' || !optional(o, ['error'], ['turn', 'startSeq', 'endSeq'])) ||
    new Set(v.messages.map(m => m.id)).size !== v.messages.length || new Set(v.issues.map(i => i.id)).size !== v.issues.length) throw new Error('消息与问题追踪记录损坏，原数据已保留')
  return v
}
