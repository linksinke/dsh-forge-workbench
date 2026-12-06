import assert from 'node:assert/strict'
import test from 'node:test'
import { hydrate, initialData } from '../src/model/index.ts'
import { emptyLedger, ledgerSender, messageKey, observeLedger, prepareMessage, resolveIssue, validateWorkLedger, type LedgerMessage, type LedgerReading } from '../src/features/mission/work-ledger.ts'
import type { EngineRpc } from '../src/features/mission/scene-sessions.ts'
import type { WireEvent } from '../src/features/chat/conversation.ts'
import { TEST_TIMES, wireEvent } from './fixtures/events.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const at = TEST_TIMES.baseline
const message = (requestId = 'r1', text = '问题一；问题二'): LedgerMessage => ({ id: messageKey('s', requestId), sessionId: 's', requestId, sceneId: 'daily', text, source: 'workbench', phase: 'saved', createdAt: at, updatedAt: at, delivery: { method: 'session/prompt', args: { request: { sessionId: 's', requestId, mode: 'queue', content: [{ type: 'text', text }] } } } })
const event = (type: string, seq: number, data: Record<string, unknown>, surfaceOp?: unknown): WireEvent => wireEvent(type, seq, data, at, surfaceOp)
const user = (seq = 2, requestId = 'r1') => event('user/message', seq, { content: [{ type: 'text', text: '输入' }], source: { kind: 'user', rpcId: requestId } })
const reading = (events: WireEvent[], queue: LedgerReading['queue'] = null): LedgerReading => ({ sessionId: 's', sceneId: 'daily', events, queue, partial: true })

test('保存失败时不发送；并发同请求只投递一次，成功后再次点击也不重发', async () => {
  let data = initialData(TEST_PATHS.root), fail = true, sent = 0
  const rpc: EngineRpc = async <T>(): Promise<T> => { assert.equal(data.workLedger?.messages[0].phase, 'saved'); sent++; return {} as T }
  const send = ledgerSender(() => data, async change => { if (fail) throw new Error('保存失败'); data = change(data) }, rpc)
  await assert.rejects(send(message()), /保存失败/)
  assert.equal(sent, 0)
  fail = false
  await Promise.all([send(message()), send(message())])
  await send(message())
  assert.equal(sent, 1)
  assert.equal(data.workLedger?.messages[0].phase, 'accepted')
})

test('响应丢失留下待核对记录，重载后按原ID和原载荷投递', async () => {
  let data = initialData(TEST_PATHS.root), lost = true
  const received: unknown[] = []
  const rpc: EngineRpc = async <T>(_method: string, args: Record<string, unknown>): Promise<T> => { received.push(args); if (lost) throw new Error('网络超时'); return {} as T }
  let send = ledgerSender(() => data, async change => { data = change(data) }, rpc)
  await assert.rejects(send(message()), /网络超时/)
  assert.equal(data.workLedger?.messages[0].phase, 'uncertain')
  data = hydrate(JSON.parse(JSON.stringify(data)), data.portableRoot)
  lost = false
  send = ledgerSender(() => data, async change => { data = change(data) }, rpc)
  await send(data.workLedger!.messages[0])
  assert.deepEqual(received[0], received[1])
  assert.equal(data.workLedger!.messages.length, 1)
})

test('多个排队输入逐条保存；队列受理不当作已经执行，队列不可用不清空记录', () => {
  let data = prepareMessage(prepareMessage(initialData(TEST_PATHS.root), message('r1')), message('r2', '另一个问题'))
  data = observeLedger(data, [reading([], [{ rpcId: 'r1' }, { rpcId: 'internal' }])], at)
  assert.deepEqual(data.workLedger?.messages.map(m => m.phase), ['accepted', 'saved'])
  data = observeLedger(data, [reading([])], at)
  assert.equal(data.workLedger?.messages.length, 2)
  assert.equal(data.workLedger?.issues.filter(i => i.state === 'open').length, 2)
})

test('同一轮多输入分别关联真实答复/结束；本轮结束不会关闭任何问题', () => {
  let data = prepareMessage(prepareMessage(initialData(TEST_PATHS.root), message('r1')), message('r2', '问题二'))
  const events = [event('turn/start', 1, { turn: 3 }), user(2, 'r1'), user(3, 'r2'), event('assistant/message', 4, { turn: 3, message: { content: [{ type: 'text', text: '只回答了一个问题' }] } }), event('turn/end', 5, { turn: 3, reason: { kind: 'completed' } })]
  data = observeLedger(data, [reading(events)], at)
  data = observeLedger(data, [reading(events)], at)
  assert.equal(data.workLedger?.messages.length, 2)
  assert.equal(data.workLedger?.messages.every(m => m.phase === 'ended' && m.endSeq === 5 && m.answerSeq === 4), true)
  assert.equal(data.workLedger?.issues.every(i => i.state === 'open'), true)
  assert.throws(() => resolveIssue(data, data.workLedger!.issues[0].id, ' '), /证据/)
  data = resolveIssue(data, data.workLedger!.issues[0].id, '会话 s / 答复事件 #4 已人工核对')
  assert.deepEqual(data.workLedger?.issues.map(i => i.state), ['done', 'open'])
})

test('流式分帧与重启恢复保留回合锚点，迟到结束能关联先前输入', () => {
  let data = prepareMessage(initialData(TEST_PATHS.root), message())
  data = observeLedger(data, [reading([event('turn/start', 1, { turn: 7 })])], at)
  data = observeLedger(data, [reading([user()])], at)
  assert.equal(data.workLedger?.messages[0].turn, 7)
  data = hydrate(JSON.parse(JSON.stringify(data)), data.portableRoot)
  data = observeLedger(data, [reading([event('assistant/message', 5, { turn: 7, message: {} }), event('turn/end', 6, { turn: 7, reason: { kind: 'aborted' } })])], at)
  assert.equal(data.workLedger?.messages[0].phase, 'ended')
  assert.equal(data.workLedger?.messages[0].endReason, 'aborted')
  assert.equal(data.workLedger?.messages[0].answerSeq, 5)
})

test('历史缺少开轮证据时不乱认后续结束；异轮答复不冒充本轮结果', () => {
  let data = observeLedger(initialData(TEST_PATHS.root), [reading([user(), event('turn/end', 6, { turn: 9, reason: { kind: 'completed' } })])], at)
  assert.equal(data.workLedger?.messages[0].phase, 'entered')
  data = observeLedger(data, [reading([event('turn/start', 1, { turn: 1 }), user(), event('assistant/message', 5, { turn: 9, message: {} })])], at)
  assert.equal(data.workLedger?.messages[0].answerSeq, undefined)
})

test('忽略上下文替换、技能与子Agent回报，只按人类来源去重导入官方输入', () => {
  const events = [event('user/message', 1, { source: { kind: 'skill-catalog' }, content: [] }), event('user/message', 2, { source: { kind: 'subagent' }, content: [] }), event('user/message', 3, { source: { kind: 'user', rpcId: 'replacement' } }, {}), user(4, 'real')]
  let data = observeLedger(initialData(TEST_PATHS.root), [reading(events)], at)
  data = observeLedger(data, [reading(events)], at)
  assert.equal(data.workLedger?.messages.length, 1)
  assert.equal(data.workLedger?.messages[0].requestId, 'real')
  assert.equal(data.workLedger?.messages[0].source, 'official')
})

test('旧快照缺字段平滑恢复，损坏追踪记录拒绝载入', () => {
  const state = hydrate(initialData(TEST_PATHS.root), TEST_PATHS.root)
  assert.deepEqual(state.workLedger, emptyLedger())
  assert.throws(() => validateWorkLedger({ messages: [{}], issues: [], observations: [] }), /损坏/)
  assert.throws(() => hydrate({ ...state, workLedger: { ...emptyLedger(), issues: [{ id: 'missing' }] } }, state.portableRoot), /损坏/)
})

test('请求载荷改变或目标不符时禁止重放，便携根迁移也不发送旧目录指令', async () => {
  let data = prepareMessage(initialData(TEST_PATHS.root), message()), sent = 0
  const rpc: EngineRpc = async <T>(): Promise<T> => { sent++; return {} as T }
  assert.throws(() => prepareMessage(data, message('r1', '改变输入')), /已经改变/)
  const wrong = message('wrong'); (wrong.delivery!.args.request as Record<string, unknown>).sessionId = 'other'
  assert.throws(() => prepareMessage(data, wrong), /不一致/)
  data = hydrate(data, TEST_PATHS.movedRoot)
  await assert.rejects(ledgerSender(() => data, async change => { data = change(data) }, rpc)(data.workLedger!.messages[0]), /已迁移/)
  assert.equal(sent, 0)
})

test('消息相位不回退，重复核对和缺字段窗口不抹掉结束证据', () => {
  let data = observeLedger(initialData(TEST_PATHS.root), [reading([event('turn/start', 1, { turn: 1 }), user(), event('turn/end', 4, { turn: 1, reason: { kind: 'error' } })])], at)
  const changedAt = data.workLedger!.messages[0].updatedAt
  data = observeLedger(data, [reading([user()])], '2026-12-03T00:30:00.000Z')
  assert.equal(data.workLedger!.messages[0].phase, 'ended')
  assert.equal(data.workLedger!.messages[0].endSeq, 4)
  assert.equal(data.workLedger!.messages[0].updatedAt, changedAt)
})
