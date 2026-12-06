import assert from 'node:assert/strict'
import test from 'node:test'
import { moveNavigationItem, navigationDropAt, showsDocumentExplorer, workingNavigationPages } from '../src/app/layout/navigation.ts'
import { initialData, type Page } from '../src/model/index.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const order: Page[] = ['home', 'chat', 'neural', 'operations', 'documents']

test('顶部导航支持拖到目标前后并保持其他入口顺序', () => {
  assert.deepEqual(moveNavigationItem(order, 'documents', 'neural', 'before'), ['home', 'chat', 'documents', 'neural', 'operations'])
  assert.deepEqual(moveNavigationItem(order, 'neural', 'operations', 'after'), ['home', 'chat', 'operations', 'neural', 'documents'])
  assert.equal(moveNavigationItem(order, 'home', 'home', 'before'), order)
})

test('家与DSH引擎不能作为排序源或落点，其他入口不能跨过固定区', () => {
  for (const fixed of ['home', 'chat'] as Page[]) {
    for (const side of ['before', 'after'] as const) {
      assert.equal(moveNavigationItem(order, fixed, 'documents', side), order)
      assert.equal(moveNavigationItem(order, 'documents', fixed, side), order)
    }
  }
})

test('鼠标按图标中点落位，可移动到首尾，原位置释放不触发保存', () => {
  const items = order.map((page, index) => ({ page, left: index * 50, right: index * 50 + 40 }))
  assert.deepEqual(navigationDropAt(items, 'documents', 100), { page: 'neural', side: 'before' })
  assert.deepEqual(navigationDropAt(items, 'neural', 240), { page: 'documents', side: 'after' })
  assert.equal(navigationDropAt(items, 'home', 220), null)
  assert.equal(navigationDropAt(items, 'neural', NaN), null)
  assert.equal(moveNavigationItem(order, 'neural', 'operations', 'before'), order)
})

test('顶部导航只按真实运行中的目标、任务、交付和会话点亮', () => {
  const data = initialData(TEST_PATHS.root)
  data.missions.push({ id: 'mission', requestId: 'request', sessionId: 'session', title: '学习', goal: '', sceneId: 'learning', directory: '', mode: 'learning', status: 'running', createdAt: '', updatedAt: '' })
  data.tasks.push({ id: 'task', title: '执行', detail: '', sceneId: 'daily', status: 'doing', createdAt: '', updatedAt: '' })
  data.operations.deliveries.push({ id: 'delivery', customerId: '', title: '交付', kind: 'paid', month: '2026-12', status: 'doing', dueAt: '', expectedAmountMinor: 0, acceptance: '', quadrant: 'plan', priorityReason: '', effortPoints: 1, owner: '', blocked: false, priorityUpdatedAt: '', priorityHistory: [], createdAt: '', updatedAt: '' })
  assert.deepEqual(workingNavigationPages(data, [{ running: true }]), ['home', 'learning', 'tasks', 'operations', 'chat'])
  data.missions[0].status = 'input'
  data.tasks[0].status = 'todo'
  data.operations.deliveries[0].status = 'review'
  assert.deepEqual(workingNavigationPages(data, [{ running: false }]), [])
})

test('右侧辅助栏只在文档工坊显示文件资源管理器', () => {
  assert.equal(showsDocumentExplorer('documents'), true)
  for (const page of ['home', 'neural', 'chat', 'operations', 'learning', 'knowledge', 'tasks', 'review', 'settings'] as Page[]) {
    assert.equal(showsDocumentExplorer(page), false, page)
  }
})
