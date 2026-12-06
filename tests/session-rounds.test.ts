import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData, hydrate } from '../src/model/index.ts'
import { roundChain, sessionRoundService, validateSessionRounds } from '../src/features/mission/session-rounds.ts'
import type { EngineRpc } from '../src/features/mission/scene-sessions.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

function fixture() {
  let state = initialData(TEST_PATHS.root), cursor = 5, serial = 0, forks = 0
  let running = false, queued = false, waiting = false, cold = false, open = false, interrupted = false
  let loseResponse = false, saveBeforeFails = false, saveAfterFails = false, verificationFails = false, changeAtFork = false
  const calls: { method: string; args: any }[] = [], children = new Set<string>()
  const rpc: EngineRpc = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    calls.push({ method, args }); const request = args.request as any
    if (method === 'session/state') return { cursor, active: !cold, running, queue: cold ? null : queued ? [{}] : [], pendingInput: waiting ? ['question'] : [] } as T
    if (method === 'session/projections') return { kind: 'sequenced', asOfSeq: cursor, values: { inbox: { 'next-turn': queued ? [{}] : [], 'next-step': [] }, turnBoundary: { openTurnStartSeq: open ? 1 : null } } } as T
    if (method === 'session/list') return { items: [{ sessionId: 'parent', cwd: TEST_PATHS.root }, ...[...children].map(sessionId => ({ sessionId, cwd: verificationFails ? TEST_PATHS.externalRoot : TEST_PATHS.root.toLowerCase().replaceAll('\\', '/') + '/' }))] } as T
    if (method === 'session/events') {
      if (request.address.sessionId === 'parent') return { cursor, hasMore: false, records: [{ event: { type: 'turn/end', seq: cursor, data: { reason: { kind: interrupted ? 'interrupted' : 'completed' } } } }] } as T
      return { cursor: request.throughSeq, hasMore: true, records: [{ event: { type: 'session/end-seed', seq: request.throughSeq, data: { inherited: true } } }] } as T
    }
    if (method === 'session/fork') {
      forks++; const sessionId = `child-${forks}`; children.add(sessionId)
      if (changeAtFork) cursor++
      if (loseResponse) throw new Error('lost response')
      return { sessionId } as T
    }
    throw new Error(method)
  }
  const persist = async (fn: (s: typeof state) => typeof state) => {
    if (saveBeforeFails || saveAfterFails && children.size) throw new Error('save failed')
    state = fn(state)
  }
  let next = sessionRoundService(() => state, persist, rpc, () => `round-${++serial}`)
  return {
    get state() { return state }, set state(v) { state = v }, calls, children,
    next: () => next('daily', 'parent'), restart: () => { next = sessionRoundService(() => state, persist, rpc, () => `round-${++serial}`) },
    get forks() { return forks }, set running(v: boolean) { running = v }, set queued(v: boolean) { queued = v }, set waiting(v: boolean) { waiting = v }, set cold(v: boolean) { cold = v }, set open(v: boolean) { open = v }, set interrupted(v: boolean) { interrupted = v },
    set loseResponse(v: boolean) { loseResponse = v }, set saveBeforeFails(v: boolean) { saveBeforeFails = v }, set saveAfterFails(v: boolean) { saveAfterFails = v }, set verificationFails(v: boolean) { verificationFails = v }, set changeAtFork(v: boolean) { changeAtFork = v }, set cursor(v: number) { cursor = v },
  }
}

test('新一轮固定完整历史边界并关联原会话，保持原目录，不重播输入', async () => {
  const f = fixture(), [a, b] = await Promise.all([f.next(), f.next()])
  assert.equal(a.sessionId, b.sessionId); assert.equal(f.forks, 1)
  assert.deepEqual(f.calls.find(c => c.method === 'session/fork')?.args, { request: { sessionId: 'parent', atSeq: 5, allowMigration: false } })
  assert.equal(f.state.sessionRounds?.[0].status, 'ready')
  assert.deepEqual(roundChain(f.state, a.sessionId), ['parent', a.sessionId])
  assert.equal(f.calls.some(c => ['session/prompt', 'session/create', 'session/cancel', 'workspace/create'].includes(c.method)), false)
  assert.deepEqual(await f.next(), a); assert.equal(f.forks, 1)
})

test('执行、排队、等待输入和未关闭轮次均不分叉', async () => {
  for (const kind of ['running', 'queued', 'waiting', 'open'] as const) {
    const f = fixture(); f[kind] = true
    await assert.rejects(f.next()); assert.equal(f.forks, 0)
  }
})

test('冷会话也核对持久队列；中断轮次需先对账', async () => {
  const f = fixture(); f.cold = true; f.queued = true
  await assert.rejects(f.next(), /待执行消息/); assert.equal(f.forks, 0)
  f.queued = false; f.interrupted = true
  await assert.rejects(f.next(), /中断/); assert.equal(f.forks, 0)
  f.interrupted = false; await f.next(); assert.equal(f.forks, 1)
})

test('保存失败之前不调用分叉', async () => {
  const f = fixture(); f.saveBeforeFails = true
  await assert.rejects(f.next(), /save failed/); assert.equal(f.forks, 0)
})

test('丢失分叉回执后包括重启都不盲目创建第二份', async () => {
  const f = fixture(); f.loseResponse = true
  await assert.rejects(f.next(), /结果待核对/)
  assert.equal(f.state.sessionRounds?.[0].status, 'uncertain')
  f.loseResponse = false; f.restart()
  await assert.rejects(f.next(), /结果待核对/); assert.equal(f.forks, 1)
})

test('已知子ID保存失败时内存保留ID；再次点击只恢复保存', async () => {
  const f = fixture(); f.saveAfterFails = true
  await assert.rejects(f.next(), /save failed/)
  f.saveAfterFails = false
  assert.equal((await f.next()).sessionId, 'child-1'); assert.equal(f.forks, 1)
})

test('新轮验证失败持久保留子ID，重启后只核对该会话', async () => {
  const f = fixture(); f.verificationFails = true
  await assert.rejects(f.next(), /历史继承或目录/)
  assert.equal(f.state.sessionRounds?.[0].sessionId, 'child-1')
  f.verificationFails = false; f.restart()
  assert.equal((await f.next()).sessionId, 'child-1'); assert.equal(f.forks, 1)
})

test('接管期间原会话新增消息不切换、不悄悄丢弃', async () => {
  const f = fixture(); f.changeAtFork = true
  await assert.rejects(f.next(), /新增了消息/)
  assert.equal(f.state.sessionRounds?.[0].status, 'uncertain')
  await assert.rejects(f.next(), /新增了消息/); assert.equal(f.forks, 1)
})

test('本地未投递或待确认的输入不遗留在上一轮', async () => {
  const f = fixture()
  f.state = { ...f.state, workLedger: { messages: [{ id: 'm', requestId: 'r', sessionId: 'parent', sceneId: 'daily', text: 'synthetic', phase: 'uncertain', source: 'workbench', createdAt: '', updatedAt: '' }], issues: [], observations: [] } }
  await assert.rejects(f.next(), /待投递或待核对/); assert.equal(f.calls.length, 0)
})

test('上报与语音沿用当前会话设置；历史消息账保持原身份', async () => {
  const f = fixture()
  const { emptyAgentCenter } = await import('../src/features/mission/agent-center.ts')
  f.state = { ...f.state, agentCenter: { ...emptyAgentCenter(), reporting: [{ sessionId: 'parent', scope: 'important', voice: false, since: '2026-01-01T00:00:00Z' }] } }
  const child = await f.next()
  const rule = f.state.agentCenter!.reporting!.find(r => r.sessionId === child.sessionId)!
  assert.equal(rule.scope, 'important'); assert.equal(rule.voice, false)
})

test('轮次关联兼容旧数据、持久恢复并拒绝损坏与循环', async () => {
  const f = fixture(); await f.next()
  assert.deepEqual(hydrate(f.state, f.state.portableRoot).sessionRounds, f.state.sessionRounds)
  assert.deepEqual(validateSessionRounds(undefined), [])
  const link = f.state.sessionRounds![0]
  for (const broken of [[{}], [link, { ...link, id: 'duplicate' }], [{ ...link, sessionId: 'parent' }], [link, { ...link, id: 'cycle', parentSessionId: 'child-1', sessionId: 'parent' }]]) assert.throws(() => validateSessionRounds(broken), /损坏/)
  assert.deepEqual(roundChain({ portableRoot: TEST_PATHS.movedRoot, sessionRounds: [link] }, 'parent'), ['parent'])
})
