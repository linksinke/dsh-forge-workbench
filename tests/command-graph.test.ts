import assert from 'node:assert/strict'
import test from 'node:test'
import { hydrate, initialData, type Graph } from '../src/model/index.ts'
import { commandTasks, connectCommands, removeCommand } from '../src/features/mission/command-graph.ts'
import { primaryNav, toolNav } from '../src/app/layout/navigation.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const graph: Graph = {
  nodes: [
    { id: 'input', title: '读取资料', kind: 'input', detail: '' },
    { id: 'output', title: '保存报告', kind: 'output', detail: '' },
  ],
  edges: [],
}

test('统一大脑入口仅出现一次，依赖保持方向并拒绝重复、循环和无效节点', () => {
  const routes = [...primaryNav, ...toolNav].map(item => item.page)
  assert.equal(routes.filter(page => page === 'neural').length, 1)
  assert.equal(routes.some(page => String(page) === 'graph'), false)
  const connected = connectCommands(graph, 'input', 'output')
  assert.deepEqual(connected.edges, [{ from: 'input', to: 'output' }])
  assert.throws(() => connectCommands(connected, 'input', 'output'), /已存在/)
  assert.throws(() => connectCommands(connected, 'output', 'input'), /循环/)
  assert.throws(() => connectCommands(graph, 'missing', 'output'), /不存在/)
  assert.equal(graph.edges.length, 0)
  assert.deepEqual(removeCommand(connected, 'input'), { nodes: [graph.nodes[1]], edges: [] })
})

test('大脑任务按依赖顺序生成，稳定关联节点并避免当前场景重复生成', () => {
  const data = initialData(TEST_PATHS.root)
  data.graph = connectCommands({ ...graph, nodes: graph.nodes.map(node => ({ ...node })).reverse() }, 'input', 'output')
  let next = 0
  const tasks = commandTasks(data, 'today', () => `task-${next++}`)
  assert.deepEqual(tasks.map(task => task.commandId), ['input', 'output'])
  data.tasks = tasks
  assert.deepEqual(hydrate(JSON.parse(JSON.stringify(data)), data.portableRoot).tasks, tasks)
  data.graph.nodes[0].title = '重命名报告'
  assert.equal(commandTasks(data, 'today', () => 'unused').length, 0)
  data.sceneId = 'learning'
  assert.equal(commandTasks(data, 'today', () => 'new').length, 2)
})

test('旧命令图任务沿用来源标记识别，普通同名待办可独立存在', () => {
  const data = initialData(TEST_PATHS.root)
  data.graph = graph
  data.tasks = [{ id: 'old', title: '读取资料', detail: '[命令图 输入]', sceneId: data.sceneId, status: 'doing', createdAt: '', updatedAt: '' }]
  assert.deepEqual(commandTasks(data, '', () => 'new').map(task => task.commandId), ['output'])
  data.tasks[0].detail = '普通任务'
  assert.equal(commandTasks(data, '', () => 'new').length, 2)
})
