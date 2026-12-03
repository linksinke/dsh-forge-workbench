import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultNavigationOrder, fileName, hydrate, initialData, learningMarkdown, normalizeNavigationOrder, topologicalOrder, type Graph } from '../src/model/index.ts'

test('便携根移动时重绑定内部场景和已导出产物，保留外部目录', () => {
  const state = initialData('D:\\Forge')
  state.scenes.push({ id: 'external', title: '外部研发', description: '', directory: 'F:\\Projects\\demo', color: '#fff' })
  state.documents.push({ id: 'doc', title: '方案', body: '正文', sceneId: 'daily', updatedAt: '2026-12-02T00:00:00Z', exportedPath: 'D:\\Forge\\程序工作区\\方案.md', exportedRevision: 'hash' })
  const moved = hydrate(state, 'E:\\Personal\\Forge')
  assert.equal(moved.portableRoot, 'E:\\Personal\\Forge')
  assert.equal(moved.scenes[0].directory, 'E:\\Personal\\Forge\\场景工作区\\daily')
  assert.equal(moved.scenes.at(-1)?.directory, 'F:\\Projects\\demo')
  assert.equal(moved.documents[0].exportedPath, 'E:\\Personal\\Forge\\程序工作区\\方案.md')
  assert.equal(state.scenes[0].directory, 'D:\\Forge\\场景工作区\\daily')
})

test('新库空值建立默认场景，未知非空数据拒绝载入', () => {
  assert.equal(hydrate(null, 'D:\\Forge').scenes.length, 4)
  assert.equal(hydrate({}, 'D:\\Forge').scenes.length, 4)
  for (const value of [42, false, 'broken', [], { schema: 2 }, { ...initialData('D:\\Forge'), scenes: [] }]) {
    assert.throws(() => hydrate(value, 'D:\\Forge'), undefined, `应拒绝 ${JSON.stringify(value)}`)
  }
})

test('导航顺序兼容旧快照，保留有效自定义顺序并补齐新增入口', () => {
  const original = initialData('D:\\Forge')
  assert.deepEqual(defaultNavigationOrder.slice(0, 4), ['home', 'chat', 'neural', 'review'])
  const { navigationOrder: ignored, ...legacy } = original
  assert.deepEqual(hydrate(legacy, 'D:\\Forge').navigationOrder, defaultNavigationOrder)
  assert.deepEqual(normalizeNavigationOrder(['tasks', 'home', 'tasks', 'unknown']), ['home', 'chat', 'tasks', ...defaultNavigationOrder.filter(page => !['tasks', 'home', 'chat'].includes(page))])
  assert.equal(defaultNavigationOrder.includes('settings'), false)
  assert.deepEqual(normalizeNavigationOrder(['settings', 'tasks', 'home']), ['home', 'chat', 'tasks', ...defaultNavigationOrder.filter(page => !['tasks', 'home', 'chat'].includes(page))])
  assert.deepEqual(normalizeNavigationOrder(['tasks', 'chat', 'operations', 'home', 'neural']), ['home', 'chat', 'tasks', 'operations', 'neural', ...defaultNavigationOrder.filter(page => !['home', 'chat', 'tasks', 'operations', 'neural'].includes(page))])

  const { navigationVersion: ignoredVersion, ...previousRelease } = original
  previousRelease.navigationOrder = ['home', 'neural', 'operations', 'chat', 'documents', 'learning', 'knowledge', 'tasks', 'review']
  assert.deepEqual(hydrate(previousRelease, 'D:\\Forge').navigationOrder, defaultNavigationOrder)
})

test('旧版业务状态兼容新增目标记录，并在便携移动时保留执行标识', () => {
  const original = initialData('D:\\Forge')
  const { missions: ignored, ...legacy } = original
  assert.deepEqual(hydrate(legacy, 'D:\\Forge').missions, [])
  original.missions.push({ id: 'mission', requestId: 'request', sessionId: 'session', title: '整理资料', goal: '保存报告', sceneId: 'daily', directory: 'D:\\Forge\\场景工作区\\daily', mode: 'auto', status: 'recovering', createdAt: '', updatedAt: '' })
  const restored = hydrate(original, 'E:\\Forge')
  assert.equal(restored.missions[0].directory, 'E:\\Forge\\场景工作区\\daily')
  assert.equal(restored.missions[0].requestId, 'request')
  assert.equal(restored.missions[0].sessionId, 'session')
})

test('旧任务默认兼容不急标记，损坏紧急度拒绝载入', () => {
  const data = initialData('D:\\Forge')
  const legacy = { id: 'legacy-task', title: '旧任务', detail: '', sceneId: 'daily', status: 'todo', createdAt: '', updatedAt: '' }
  assert.equal(hydrate({ ...data, tasks: [legacy] }, 'D:\\Forge').tasks[0].priority, undefined)
  assert.throws(() => hydrate({ ...data, tasks: [{ ...legacy, priority: 'highest' }] }, 'D:\\Forge'))
})

test('旧版快照自动补齐空经营域，损坏引用和超额核销拒绝载入', () => {
  const original = initialData('D:\\Forge')
  const { operations: ignored, ...legacy } = original
  assert.deepEqual(hydrate(legacy, 'D:\\Forge').operations, original.operations)
  original.operations.customers.push({ id: 'customer', name: '客户', source: '介绍', stage: 'active', tier: 'normal', note: '', createdAt: '', updatedAt: '' })
  original.operations.deliveries.push({ id: 'delivery', customerId: 'customer', title: '成果', kind: 'paid', month: '2026-12', status: 'doing', dueAt: '', expectedAmountMinor: 10000, acceptance: '', quadrant: 'unassessed', priorityReason: '', effortPoints: 0, owner: '', blocked: false, priorityUpdatedAt: '', priorityHistory: [], createdAt: '', updatedAt: '' })
  original.operations.payments.push({ id: 'payment', customerId: 'customer', channel: 'wechat', amountMinor: 5000, currency: 'CNY', status: 'matched', memo: '', paidAt: '', createdAt: '' })
  original.operations.allocations.push({ id: 'allocation', transactionId: 'payment', deliveryId: 'delivery', amountMinor: 6000, createdAt: '' })
  assert.throws(() => hydrate(original, 'D:\\Forge'), /损坏/)
})

test('旧经营快照的交付自动迁移为待评估且不伪造判断依据', () => {
  const original = initialData('D:\\Forge')
  const legacyDelivery = { id: 'delivery', customerId: 'customer', title: '旧交付', kind: 'paid', month: '2026-12', status: 'doing', dueAt: '', expectedAmountMinor: 10000, acceptance: '', createdAt: '', updatedAt: '' }
  const restored = hydrate({ ...original, operations: { ...original.operations, customers: [{ id: 'customer', name: '客户', source: '介绍', stage: 'active', tier: 'normal', note: '', createdAt: '', updatedAt: '' }], deliveries: [legacyDelivery] } }, 'D:\\Forge')
  assert.equal(restored.operations.deliveries[0].quadrant, 'unassessed')
  assert.equal(restored.operations.deliveries[0].priorityReason, '')
  assert.deepEqual(restored.operations.deliveries[0].priorityHistory, [])
})

test('目标的损坏错误字段拒绝进入界面状态', () => {
  const data = initialData('D:\\Forge')
  const mission = { id: 'mission', requestId: 'request', sessionId: 'session', title: '整理资料', goal: '保存报告', sceneId: 'daily', directory: 'D:\\Forge\\场景工作区\\daily', mode: 'auto', status: 'recovering', createdAt: '', updatedAt: '', lastError: { code: 'broken' } }
  assert.throws(() => hydrate({ ...data, missions: [mission] }, 'D:\\Forge'))
})

test('缺损的场景和文档数据得到恢复错误', () => {
  for (const change of [{ scenes: [{ id: 'bad' }] }, { documents: [{ id: 'bad', title: null }] }, { learning: [{ notes: null }] }]) {
    assert.throws(() => hydrate({ ...initialData('D:\\Forge'), ...change }, 'D:\\Forge'))
  }
})

test('命令图保持依赖顺序并拒绝未知依赖、重复节点和循环', () => {
  const graph: Graph = {
    nodes: [{ id: 'output', title: '交付', kind: 'output', detail: '' }, { id: 'input', title: '资料', kind: 'input', detail: '' }, { id: 'verify', title: '验证', kind: 'review', detail: '' }],
    edges: [{ from: 'input', to: 'verify' }, { from: 'verify', to: 'output' }],
  }
  assert.deepEqual(topologicalOrder(graph).map(n => n.id), ['input', 'verify', 'output'])
  assert.throws(() => topologicalOrder({ ...graph, nodes: [...graph.nodes, graph.nodes[0]] }), /重复/)
  assert.throws(() => topologicalOrder({ ...graph, edges: [{ from: 'missing', to: 'input' }] }), /不存在/)
  assert.throws(() => topologicalOrder({ ...graph, edges: [...graph.edges, { from: 'output', to: 'input' }] }), /循环/)
})

test('学习转文档保留来源、时间点、笔记与总结', () => {
  const markdown = learningMarkdown({ id: 'course', title: 'Agent', url: 'https://example.com/lesson', createdAt: '', summary: '实际验证产物', notes: [{ id: 'note', timestamp: '12:30', body: '工具调用和返回保持关联', createdAt: '' }] })
  for (const expected of ['# Agent', 'https://example.com/lesson', '12:30', '工具调用和返回保持关联', '实际验证产物']) assert.ok(markdown.includes(expected))
})

test('导出文件名过滤路径分隔和非法字符', () => {
  assert.equal(fileName('  方案<草稿> / 实验:01?.  '), '方案_草稿_ _ 实验_01_')
  assert.equal(fileName(' ... '), '未命名文档')
})
