import test from 'node:test'
import assert from 'node:assert/strict'
import { initialData, hydrate, type AppData } from '../src/model/index.ts'
import { ledgerSender, messageKey, prepareMessage, type LedgerMessage } from '../src/features/mission/work-ledger.ts'
import { emptyRestartRecovery, restartCandidates, restartRecoveryService, validateRestartRecovery } from '../src/features/mission/restart-recovery.ts'
import type { EngineRpc } from '../src/features/mission/scene-sessions.ts'
import type { WireEvent } from '../src/features/chat/conversation.ts'
import { TEST_PATHS } from './variable.ts'

const at = '2026-12-06T12:00:00Z'
const event = (type: string, seq: number, data: Record<string, unknown>): WireEvent => ({ type, seq, time: Date.parse(at), data })
function harness() {
  let data = initialData(TEST_PATHS.root), next = 0, sends = 0, failSave = false, failRpc = false
  const original: LedgerMessage = { id: messageKey('session', 'original'), sessionId: 'session', requestId: 'original', sceneId: 'daily', root: data.portableRoot, text: '原任务', source: 'workbench', phase: 'entered', entrySeq: 2, turn: 1, createdAt: at, updatedAt: at, delivery: { method: 'session/prompt', args: { request: { sessionId: 'session', requestId: 'original', mode: 'queue', content: [{ type: 'text', text: '原任务' }] } } } }
  data = prepareMessage(data, original)
  data.missions = [{ id: 'mission', requestId: 'original', sessionId: 'session', title: '原任务', goal: '原任务', sceneId: 'daily', directory: TEST_PATHS.root, mode: 'auto', status: 'running', createdAt: at, updatedAt: at }]
  const live = [{ sessionId: 'session', cwd: TEST_PATHS.root, running: false }]
  const state = { running: false, pendingInput: [] as string[], queue: [] as { rpcId: string }[] | null }
  let rows = [event('turn/start', 1, { turn: 1 }), event('user/message', 2, { source: { kind: 'user', rpcId: 'original' }, content: [{ type: 'text', text: '原任务' }] })]
  let hasMore = false, projection: unknown = null, tipChanged = false
  const calls: string[] = [], deliveries: Record<string, unknown>[] = []
  const persist = async (change: (data: AppData) => AppData) => { if (failSave) throw new Error('synthetic save failure'); data = change(data) }
  const rpc: EngineRpc = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    calls.push(method)
    if (method === 'session/state') return structuredClone(state) as T
    if (method === 'session/events') return { records: rows.map(event => ({ event })), hasMore, cursor: (rows.at(-1)?.seq || 0) + (tipChanged && (args.request as { maxMessages?: number }).maxMessages === 1 ? 1 : 0) } as T
    if (method === 'session/projections') return { values: { conversationContinuation: projection } } as T
    if (method === 'session/prompt') {
      sends++; deliveries.push(args)
      assert.ok(data.restartRecovery?.records.length || (args.request as { requestId?: string }).requestId === 'original')
      assert.ok(data.workLedger?.messages.some(m => m.requestId === (args.request as { requestId?: string }).requestId))
      if (failRpc) throw new Error('synthetic lost receipt')
      return { accepted: true } as T
    }
    throw new Error(`unexpected ${method}`)
  }
  const service = () => restartRecoveryService({ current: () => data, persist, rpc, send: ledgerSender(() => data, persist, rpc), now: () => at, uid: () => `resume-${++next}` })
  return { original, live, state, calls, deliveries, service, get data() { return data }, set data(value) { data = value }, get rows() { return rows }, set rows(value) { rows = value }, get sends() { return sends }, set failSave(value: boolean) { failSave = value }, set failRpc(value: boolean) { failRpc = value }, set projection(value: unknown) { projection = value }, set hasMore(value: boolean) { hasMore = value }, set tipChanged(value: boolean) { tipChanged = value } }
}

test('退出重开在同一会话续接一次，保存请求后才发送，任务流水与历史保留', async () => {
  const h = harness(), recover = h.service()
  await Promise.all([recover(h.original, h.live), recover(h.original, h.live)])
  assert.equal(h.sends, 1)
  assert.equal(h.data.missions[0].sessionId, 'session'); assert.equal(h.data.missions[0].requestId, 'resume-1')
  assert.equal(h.data.missions[0].attempts?.[0].requestId, 'original')
  assert.equal(h.data.restartRecovery?.records[0].status, 'resumed')
  h.data = hydrate(JSON.parse(JSON.stringify(h.data)), TEST_PATHS.root)
  await h.service()(h.original, h.live)
  assert.equal(h.sends, 1)
  const input = h.deliveries[0].request as { sessionId: string; content: { text: string }[] }
  assert.equal(input.sessionId, 'session'); assert.match(input.content[0].text, /先核对已有文件/)
  assert.ok(!h.calls.includes('session/create'))
})

test('已完成、手动停止、已有后续输入不自动重开', async () => {
  for (const reason of [{ kind: 'completed' }, { kind: 'aborted', reason: { kind: 'user' } }]) {
    const h = harness(); h.rows.push(event('turn/end', 3, { turn: 1, reason }))
    await h.service()(h.original, h.live); assert.equal(h.sends, 0)
    assert.equal(h.data.restartRecovery?.records[0].status, 'finished')
  }
  const h = harness(); h.rows.push(event('user/message', 3, { source: { kind: 'user', rpcId: 'new-human-input' } }))
  await h.service()(h.original, h.live); assert.equal(h.sends, 0)
})

test('执行中、排队、待输入和队列未知只接回跟踪，不额外发模型输入', async () => {
  for (const patch of [{ running: true }, { queue: [{ rpcId: 'original' }] }, { pendingInput: ['approval'] }, { queue: null }]) {
    const h = harness(); Object.assign(h.state, patch)
    await h.service()(h.original, h.live); assert.equal(h.sends, 0)
  }
})

test('明确未投递消息使用原ID原载荷，受理但缺执行证据不盲目重发', async () => {
  for (const phase of ['saved', 'uncertain', 'accepted'] as const) {
    const h = harness(); h.rows = []; h.original.phase = phase
    h.data.workLedger!.messages[0].phase = phase
    await h.service()(h.original, h.live)
    assert.equal(h.sends, phase === 'accepted' ? 0 : 1)
    if (h.sends) assert.deepEqual(h.deliveries[0], h.original.delivery!.args)
  }
})

test('恢复响应丢失后重建服务仍使用同一ID，已有执行证据后不重发', async () => {
  const h = harness(); h.failRpc = true
  await assert.rejects(h.service()(h.original, h.live), /lost receipt/)
  assert.equal(h.data.restartRecovery?.records[0].status, 'prepared')
  h.failRpc = false
  h.rows.push(event('turn/start', 3, { turn: 2 }), event('user/message', 4, { source: { rpcId: 'resume-1', kind: 'user' } }))
  await h.service()(h.original, h.live)
  assert.equal(h.sends, 1); assert.equal(h.data.restartRecovery?.records[0].requestId, 'resume-1')
})

test('官方允许的失败回合用空内容续接，权限等错误不擅自恢复', async () => {
  for (const eligible of [true, false]) {
    const h = harness(); h.rows.push(event('turn/end', 3, { turn: 1, reason: { kind: 'error' } })); h.projection = eligible ? 3 : null
    await h.service()(h.original, h.live); assert.equal(h.sends, eligible ? 1 : 0)
    if (eligible) assert.deepEqual((h.deliveries[0].request as { content: unknown[] }).content, [])
  }
})

test('保存失败、禁用、目录变化、缺会话、子任务及迟到新事件均不发任务', async () => {
  const fail = harness(); fail.failSave = true; await assert.rejects(fail.service()(fail.original, fail.live), /save failure/); assert.equal(fail.sends, 0)
  const off = harness(); off.data.restartRecovery = { enabled: false, records: [] }; await assert.rejects(off.service()(off.original, off.live), /暂停/); assert.equal(off.sends, 0)
  for (const live of [[], [{ sessionId: 'session', cwd: `${TEST_PATHS.root}/other`, running: false }], [{ sessionId: 'session', cwd: TEST_PATHS.root, running: false, parentSessionId: 'parent' }]]) {
    const h = harness(); await h.service()(h.original, live); assert.equal(h.sends, 0)
  }
  const changed = harness(); changed.tipChanged = true; await changed.service()(changed.original, changed.live); assert.equal(changed.sends, 0)
  const cancelled = harness(); await assert.rejects(cancelled.service()(cancelled.original, cancelled.live, () => false), /暂停/); assert.equal(cancelled.sends, 0)
})

test('历史缺口不猜测原回合；恢复记录严格校验且旧快照默认开启', async () => {
  const h = harness(); h.hasMore = true; h.rows = [event('assistant/message', 20, { turn: 1 })]
  await h.service()(h.original, h.live); assert.equal(h.sends, 0)
  assert.deepEqual(validateRestartRecovery(undefined), emptyRestartRecovery())
  assert.equal(hydrate(initialData(TEST_PATHS.root), TEST_PATHS.root).restartRecovery?.enabled, true)
  assert.equal(restartCandidates(h.data).length, 1)
  assert.throws(() => validateRestartRecovery({ enabled: true, records: [{ messageId: 'x' }] }), /损坏/)
})
