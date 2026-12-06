import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultNavigationOrder, fileName, hydrate, initialData, learningMarkdown, normalizeNavigationOrder, topologicalOrder, type Graph } from '../src/model/index.ts'
import { TEST_FILES, TEST_PATHS, v1Path, v2Path } from './fixtures/paths.ts'

test('便携根移动时重绑定内部场景和已导出产物，保留外部目录', () => {
  const state = initialData(TEST_PATHS.root)
  state.scenes.push({ id: 'external', title: '外部研发', description: '', directory: TEST_PATHS.projectRoot, color: '#fff' })
  state.documents.push({ id: 'doc', title: '方案', body: '正文', sceneId: 'daily', updatedAt: '2026-12-02T00:00:00Z', exportedPath: v1Path.program(TEST_PATHS.root, TEST_FILES.plan), exportedRevision: 'hash' })
  const moved = hydrate(state, TEST_PATHS.movedRoot)
  assert.equal(moved.portableRoot, TEST_PATHS.movedRoot)
  assert.equal(moved.scenes[0].directory, v1Path.scene('daily', TEST_PATHS.movedRoot))
  assert.equal(moved.scenes.at(-1)?.directory, TEST_PATHS.projectRoot)
  assert.equal(moved.documents[0].exportedPath, v1Path.program(TEST_PATHS.movedRoot, TEST_FILES.plan))
  assert.equal(state.scenes[0].directory, v1Path.scene('daily'))
})

test('同一程序根从layout-v1迁移到layout-v2时重写受管工作区路径', () => {
  const state = initialData(TEST_PATHS.root, 1)
  state.programWorkspace = { directory: v1Path.program(), source: 'default', updatedAt: '' }
  state.scenes.push({ id: 'external', title: '外部研发', description: '', directory: TEST_PATHS.projectRoot, color: '#fff' })
  state.documents.push({ id: 'doc', title: '方案', body: '', sceneId: 'daily', updatedAt: '', exportedPath: v1Path.program(TEST_PATHS.root, TEST_FILES.plan) })
  state.missions.push({ id: 'mission', requestId: 'request', sessionId: 'session', title: '迁移', goal: '验证路径', sceneId: 'daily', directory: v1Path.scene('daily'), mode: 'auto', status: 'recovering', createdAt: '', updatedAt: '' })
  state.documents[0].sourceRoot = v1Path.project(TEST_PATHS.root, '研究')

  const migrated = hydrate(state, TEST_PATHS.root, 2)

  assert.equal(migrated.layoutVersion, 2)
  assert.equal(migrated.programWorkspace?.directory, v2Path.program())
  assert.equal(migrated.scenes[0].directory, v2Path.scene('daily'))
  assert.equal(migrated.scenes.at(-1)?.directory, TEST_PATHS.projectRoot)
  assert.equal(migrated.documents[0].exportedPath, v2Path.program(TEST_PATHS.root, TEST_FILES.plan))
  assert.equal(migrated.documents[0].sourceRoot, v2Path.project(TEST_PATHS.root, '研发线', '研究'))
  assert.equal(migrated.missions[0].directory, v2Path.scene('daily'))
})

test('新库空值建立默认场景，未知非空数据拒绝载入', () => {
  assert.equal(hydrate(null, TEST_PATHS.root).scenes.length, 4)
  assert.equal(hydrate({}, TEST_PATHS.root).scenes.length, 4)
  for (const value of [42, false, 'broken', [], { schema: 2 }, { ...initialData(TEST_PATHS.root), scenes: [] }]) {
    assert.throws(() => hydrate(value, TEST_PATHS.root), undefined, `应拒绝 ${JSON.stringify(value)}`)
  }
})

test('导航顺序兼容旧快照，保留有效自定义顺序并补齐新增入口', () => {
  const original = initialData(TEST_PATHS.root)
  assert.deepEqual(defaultNavigationOrder.slice(0, 4), ['home', 'chat', 'neural', 'review'])
  const { navigationOrder: ignored, ...legacy } = original
  assert.deepEqual(hydrate(legacy, TEST_PATHS.root).navigationOrder, defaultNavigationOrder)
  assert.deepEqual(normalizeNavigationOrder(['tasks', 'home', 'tasks', 'unknown']), ['home', 'chat', 'tasks', ...defaultNavigationOrder.filter(page => !['tasks', 'home', 'chat'].includes(page))])
  assert.equal(defaultNavigationOrder.includes('settings'), false)
  assert.deepEqual(normalizeNavigationOrder(['settings', 'tasks', 'home']), ['home', 'chat', 'tasks', ...defaultNavigationOrder.filter(page => !['tasks', 'home', 'chat'].includes(page))])
  assert.deepEqual(normalizeNavigationOrder(['tasks', 'chat', 'operations', 'home', 'neural']), ['home', 'chat', 'tasks', 'operations', 'neural', ...defaultNavigationOrder.filter(page => !['home', 'chat', 'tasks', 'operations', 'neural'].includes(page))])

  const { navigationVersion: ignoredVersion, ...previousRelease } = original
  previousRelease.navigationOrder = ['home', 'neural', 'operations', 'chat', 'documents', 'learning', 'knowledge', 'tasks', 'review']
  assert.deepEqual(hydrate(previousRelease, TEST_PATHS.root).navigationOrder, defaultNavigationOrder)
})

test('旧版业务状态兼容新增目标记录，并在便携移动时保留执行标识', () => {
  const original = initialData(TEST_PATHS.root)
  const { missions: ignored, ...legacy } = original
  assert.deepEqual(hydrate(legacy, TEST_PATHS.root).missions, [])
  original.missions.push({ id: 'mission', requestId: 'request', sessionId: 'session', title: '整理资料', goal: '保存报告', sceneId: 'daily', directory: v1Path.scene('daily'), mode: 'auto', status: 'recovering', createdAt: '', updatedAt: '' })
  const restored = hydrate(original, TEST_PATHS.movedRoot)
  assert.equal(restored.missions[0].directory, v1Path.scene('daily', TEST_PATHS.movedRoot))
  assert.equal(restored.missions[0].requestId, 'request')
  assert.equal(restored.missions[0].sessionId, 'session')
})

test('旧任务默认兼容不急标记，损坏紧急度拒绝载入', () => {
  const data = initialData(TEST_PATHS.root)
  const legacy = { id: 'legacy-task', title: '旧任务', detail: '', sceneId: 'daily', status: 'todo', createdAt: '', updatedAt: '' }
  assert.equal(hydrate({ ...data, tasks: [legacy] }, TEST_PATHS.root).tasks[0].priority, undefined)
  assert.throws(() => hydrate({ ...data, tasks: [{ ...legacy, priority: 'highest' }] }, TEST_PATHS.root))
})

test('旧版快照自动补齐空经营域，损坏引用和超额核销拒绝载入', () => {
  const original = initialData(TEST_PATHS.root)
  const { operations: ignored, ...legacy } = original
  assert.deepEqual(hydrate(legacy, TEST_PATHS.root).operations, original.operations)
  original.operations.customers.push({ id: 'customer', name: '客户', source: '介绍', stage: 'active', tier: 'normal', note: '', createdAt: '', updatedAt: '' })
  original.operations.deliveries.push({ id: 'delivery', customerId: 'customer', title: '成果', kind: 'paid', month: '2026-12', status: 'doing', dueAt: '', expectedAmountMinor: 10000, acceptance: '', quadrant: 'unassessed', priorityReason: '', effortPoints: 0, owner: '', blocked: false, priorityUpdatedAt: '', priorityHistory: [], createdAt: '', updatedAt: '' })
  original.operations.payments.push({ id: 'payment', customerId: 'customer', channel: 'wechat', amountMinor: 5000, currency: 'CNY', status: 'matched', memo: '', paidAt: '', createdAt: '' })
  original.operations.allocations.push({ id: 'allocation', transactionId: 'payment', deliveryId: 'delivery', amountMinor: 6000, createdAt: '' })
  assert.throws(() => hydrate(original, TEST_PATHS.root), /损坏/)
})

test('旧经营快照的交付自动迁移为待评估且不伪造判断依据', () => {
  const original = initialData(TEST_PATHS.root)
  const legacyDelivery = { id: 'delivery', customerId: 'customer', title: '旧交付', kind: 'paid', month: '2026-12', status: 'doing', dueAt: '', expectedAmountMinor: 10000, acceptance: '', createdAt: '', updatedAt: '' }
  const restored = hydrate({ ...original, operations: { ...original.operations, customers: [{ id: 'customer', name: '客户', source: '介绍', stage: 'active', tier: 'normal', note: '', createdAt: '', updatedAt: '' }], deliveries: [legacyDelivery] } }, TEST_PATHS.root)
  assert.equal(restored.operations.deliveries[0].quadrant, 'unassessed')
  assert.equal(restored.operations.deliveries[0].priorityReason, '')
  assert.deepEqual(restored.operations.deliveries[0].priorityHistory, [])
})

test('目标的损坏错误字段拒绝进入界面状态', () => {
  const data = initialData(TEST_PATHS.root)
  const mission = { id: 'mission', requestId: 'request', sessionId: 'session', title: '整理资料', goal: '保存报告', sceneId: 'daily', directory: v1Path.scene('daily'), mode: 'auto', status: 'recovering', createdAt: '', updatedAt: '', lastError: { code: 'broken' } }
  assert.throws(() => hydrate({ ...data, missions: [mission] }, TEST_PATHS.root))
})

test('缺损的场景和文档数据得到恢复错误', () => {
  for (const change of [{ scenes: [{ id: 'bad' }] }, { documents: [{ id: 'bad', title: null }] }, { learning: [{ notes: null }] }]) {
    assert.throws(() => hydrate({ ...initialData(TEST_PATHS.root), ...change }, TEST_PATHS.root))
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
