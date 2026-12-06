import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultBrainSession, formatUsage, readProjectionBatch, recentSessions, sessionUsage, watchedWork, workSummary } from '../src/features/mission/brain-monitor.ts'
import { initialData } from '../src/model/index.ts'
import { buildNeuralGraph } from '../src/features/mission/neural-graph.ts'
import type { Mission, Task } from '../src/model/index.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const mission = (id: string, status: Mission['status'], verification?: Mission['verification']): Mission => ({ id, requestId: id, sessionId: `s-${id}`, sceneId: 'scene', directory: TEST_PATHS.root, title: id, goal: id, mode: 'auto', status, createdAt: '2026-12-02', updatedAt: '2026-12-02', verification })
const task = (id: string, status: Task['status']): Task => ({ id, status, sceneId: 'scene', title: id, detail: id, createdAt: '2026-12-02', updatedAt: '2026-12-02' })

test('用量遵循官方四个互斥桶，输出不重复累加解码与 reasoning', () => {
  const stat = sessionUsage({ tokenUsage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40, reasoningTokens: 7 }, sessionStats: { turns: 2, steps: 3, decodeTokens: 20, decodeMs: 500 } })
  assert.equal(stat.total, 100)
  assert.equal(stat.decode, 20)
  assert.equal(stat.speed, 40)
  assert.equal(stat.turns, 2)
})

test('真实零、未返回、无效数值分开，不推算缺失桶或无计时的速度', () => {
  assert.equal(formatUsage(sessionUsage().total), '—')
  const zero = sessionUsage({ tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, sessionStats: { turns: 0, decodeTokens: 0, decodeMs: 0 } })
  assert.equal(formatUsage(zero.total), '0')
  assert.equal(zero.turns, 0)
  assert.equal(zero.speed, undefined)
  assert.equal(sessionUsage({ tokenUsage: { uncachedInputTokens: 1, outputTokens: -1, cacheReadTokens: NaN, cacheWriteTokens: Infinity } }).total, undefined)
  assert.equal(sessionUsage({ tokenUsage: { totalTokens: 500 } }).total, undefined)
  assert.equal(sessionUsage({ tokenUsage: [], sessionStats: null, modelSelection: 'unknown' }).model, '—')
})

test('运行会话优先、按最近更新时间取 30 条，且不修改源列表', () => {
  const list = Array.from({ length: 40 }, (_, index) => ({ sessionId: String(index), running: index === 1, updatedAt: index }))
  const sorted = recentSessions(list)
  assert.equal(sorted.length, 30)
  assert.equal(sorted[0].sessionId, '1')
  assert.equal(sorted[1].sessionId, '39')
  assert.equal(list[0].sessionId, '0')
})

test('默认会话按实际 cwd 对应场景，不跨目录借用会话', () => {
  const list = [
    { sessionId: 'other', running: true, cwd: 'D:/other', updatedAt: 200 },
    { sessionId: 'current', running: false, cwd: 'd:/工作区/研究/', updatedAt: 100 },
  ]
  assert.equal(defaultBrainSession(list, 'D:\\工作区\\研究'), 'current')
  assert.equal(defaultBrainSession(list, 'D:/new'), '')
})

test('完成状态须有核验通过，任务不伪造与会话的关联', () => {
  const work = watchedWork({ missions: [mission('running', 'running'), mission('unverified', 'verify'), mission('done', 'verify', { status: 'pass', summary: 'ok', checkedAt: '', files: [] }), mission('stopped', 'cancelled'), mission('failed', 'verify', { status: 'fail', summary: 'missing', checkedAt: '', files: [] })], tasks: [task('todo', 'todo'), task('doing', 'doing'), task('complete', 'done')] })
  assert.equal(work[0].state, 'attention')
  assert.equal(work.find(item => item.id === 'unverified')?.state, 'attention')
  assert.equal(work.find(item => item.id === 'failed')?.state, 'attention')
  assert.equal(work.find(item => item.id === 'done')?.state, 'done')
  assert.equal(work.find(item => item.id === 'todo')?.sessionId, undefined)
  assert.equal(work.find(item => item.id === 'running')?.sessionId, 's-running')
})

test('进行中统一包含实际运行目标和doing任务，排队和连接阶段不误计执行', () => {
  const data = initialData(TEST_PATHS.root)
  data.missions = [mission('run', 'running'), mission('queue', 'queued'), mission('start', 'starting'), mission('input', 'input'), mission('verify', 'verify'), mission('recover', 'recovering'), mission('error', 'error'), mission('done', 'verify', { status: 'pass', summary: 'ok', checkedAt: '', files: [] }), mission('stop', 'cancelled')]
  data.tasks = [task('doing', 'doing'), task('todo', 'todo'), task('done-task', 'done')]
  const summary = workSummary(data)
  assert.deepEqual(new Set(summary.active.map(item => item.id)), new Set(['run', 'doing']))
  assert.deepEqual(new Set(summary.todo.map(item => item.id)), new Set(['queue', 'start', 'todo']))
  assert.equal(summary.attention.length, 4)
  assert.equal(summary.unfinished.length, 9)
  assert.equal(summary.work.length, 12)
  const graph = buildNeuralGraph(data, [])
  assert.deepEqual(new Set(graph.nodes.filter(item => ['mission', 'task'].includes(item.kind) && item.activity === 'working').map(item => item.id)), new Set(summary.active.map(item => item.nodeId)))
})

test('核验结果变动后顶栏与盯盘同时从待处理退出，保留普通任务独立身份', () => {
  const data = { missions: [mission('deliver', 'verify')], tasks: [task('deliver', 'doing')] }
  assert.equal(workSummary(data).attention.length, 1)
  data.missions[0].verification = { status: 'pass', summary: 'ok', checkedAt: '', files: [] }
  const summary = workSummary(data)
  assert.equal(summary.attention.length, 0)
  assert.equal(summary.active.length, 1)
  assert.equal(summary.active[0].kind, 'task')
  assert.equal(summary.active[0].sessionId, undefined)
})

test('投影批量读取最多三个并发，单会话失败不阻断其他读取', async () => {
  let active = 0
  let max = 0
  const result = await readProjectionBatch(['a', 'b', 'bad', 'c', 'd', 'e', 'f'], async id => {
    active++
    max = Math.max(max, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    if (id === 'bad') throw new Error('missing')
    return { id }
  })
  assert.equal(max, 3)
  assert.equal(result.length, 7)
  assert.match(result.find(item => item.id === 'bad')?.error || '', /missing/)
  assert.equal(result.filter(item => item.value).length, 6)
})

test('收起面板后不再启动队列里剩余的投影读取', async () => {
  let open = true
  let called = 0
  const result = await readProjectionBatch(['a', 'b', 'c', 'd', 'e'], async id => {
    called++
    open = false
    return id
  }, 1, () => open)
  assert.equal(called, 1)
  assert.equal(result.length, 1)
})
