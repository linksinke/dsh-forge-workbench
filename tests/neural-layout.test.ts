import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData } from '../src/model/index.ts'
import { activityLabel, buildNeuralGraph } from '../src/features/mission/neural-graph.ts'
import { clusterLayout, curvePoint, edgeCurve, topologyKey } from '../src/features/mission/neural-layout.ts'
import { paintNeuralFrame } from '../src/features/mission/neural-paint.ts'
import { TEST_PATHS, v1Path } from './fixtures/paths.ts'

test('空工作区显示真实中枢和默认场景，没有虚构技能、角色或运行节点', () => {
  const data = initialData(TEST_PATHS.root)
  const graph = buildNeuralGraph(data, [])
  assert.equal(graph.nodes.length, 5)
  assert.equal(graph.nodes[0].id, 'workspace:root')
  assert.equal(graph.nodes.some(node => node.activity === 'working'), false)
  assert.equal(graph.edges.length, 4)
  for (const edge of graph.edges) assert.equal(edge.from, 'workspace:root')
})

test('真实会话和任务关联保留ID、方向和来源说明，已核验目标不继续点亮', () => {
  const data = initialData(TEST_PATHS.root)
  data.missions = [{ id: 'm', requestId: 'r', sessionId: 's', sceneId: 'daily', directory: data.scenes[0].directory, title: '目标', goal: '形成文件', mode: 'auto', status: 'verify', verification: { status: 'pass', summary: 'ok', checkedAt: '', files: [] }, createdAt: '', updatedAt: '' }]
  const graph = buildNeuralGraph(data, [{ sessionId: 's', running: false, cwd: data.scenes[0].directory }, { sessionId: 'child', parentSessionId: 's', running: true }])
  assert.equal(graph.nodes.find(node => node.id === 'mission:m')?.activity, 'done')
  assert.equal(graph.edges.some(edge => edge.from === 'workspace:root' && edge.to === 'session:s' && edge.reason.includes('DSH 中枢')), true)
  assert.equal(graph.edges.some(edge => edge.from === 'workspace:root' && edge.to === 'session:child' && edge.reason.includes('DSH 中枢')), true)
  assert.equal(graph.edges.some(edge => edge.from === 'mission:m' && edge.to === 'session:s'), true)
  assert.equal(graph.edges.some(edge => edge.from === 'session:s' && edge.to === 'session:child' && edge.reason.includes('parentSessionId')), true)
})

test('未匹配场景目录的官方会话仍连接中枢并靠近中枢排布', () => {
  const data = initialData(TEST_PATHS.root)
  const graph = buildNeuralGraph(data, [{ sessionId: 'external', running: false, cwd: v1Path.program(TEST_PATHS.root, '01-输入素材') }])
  assert.equal(graph.edges.some(edge => edge.from === 'workspace:root' && edge.to === 'session:external'), true)
  assert.equal(graph.edges.some(edge => edge.to === 'session:external' && edge.from.startsWith('scene:')), false)
  const positions = clusterLayout(graph.nodes, graph.edges, 900, 700)
  const root = positions['workspace:root'], session = positions['session:external']
  assert.ok(Math.hypot(session.x - root.x, session.y - root.y) < 170)
})

test('聚簇布局适应横向、窄栏和小区域，节点位置有限且保持在边界内', () => {
  const data = initialData(TEST_PATHS.root)
  data.tasks = Array.from({ length: 70 }, (_, i) => ({ id: `t${i}`, title: `任务${i}`, detail: '', sceneId: data.scenes[i % 4].id, status: 'todo', createdAt: '', updatedAt: '' }))
  const graph = buildNeuralGraph(data, [])
  for (const [width, height] of [[1320, 790], [430, 780], [280, 250]]) {
    const result = clusterLayout(graph.nodes, graph.edges, width, height)
    for (const point of Object.values(result)) assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height)
    assert.deepEqual(result['workspace:root'], { x: width / 2, y: height / 2 })
  }
})

test('轮询状态与文字变化不改变拓扑签名和布局，输入顺序变化不产生随机跳位', () => {
  const graph = buildNeuralGraph(initialData(TEST_PATHS.root), [])
  const changed = graph.nodes.map(node => ({ ...node, title: '编辑后的标题', activity: 'working' as const }))
  assert.equal(topologyKey(graph.nodes, graph.edges), topologyKey(changed, [...graph.edges].reverse()))
  assert.deepEqual(clusterLayout(graph.nodes, graph.edges, 900, 700), clusterLayout([...graph.nodes].reverse(), [...graph.edges].reverse(), 900, 700))
})

test('神经连线与传播粒子共用同一曲线，端点和方向保持准确', () => {
  const a = { x: 20, y: 60 }, b = { x: 300, y: 200 }, control = edgeCurve(a, b, 8)
  assert.deepEqual(curvePoint(a, control, b, 0), a)
  assert.deepEqual(curvePoint(a, control, b, 1), b)
  const middle = curvePoint(a, control, b, .5)
  assert.ok(middle.x > a.x && middle.x < b.x)
  assert.ok(middle.y > a.y && middle.y < b.y)
})

test('等待输入、完成和失败使用真实五态，只有执行中的节点点亮', () => {
  const data = initialData(TEST_PATHS.root)
  data.missions = ['queued', 'running', 'input', 'recovering', 'error', 'verify'].map((status, i) => ({ id: `m${i}`, requestId: `r${i}`, sessionId: `s${i}`, sceneId: 'daily', directory: '', title: status, goal: '', mode: 'auto', status: status as 'queued', createdAt: '', updatedAt: '' }))
  const graph = buildNeuralGraph(data, [])
  assert.deepEqual(graph.nodes.filter(node => node.kind === 'mission').map(node => node.activity), ['waiting', 'working', 'waiting', 'waiting', 'failed', 'waiting'])
  assert.equal(activityLabel({ kind: 'mission', activity: 'done' }), '已核验')
  assert.equal(activityLabel({ kind: 'task', activity: 'done' }), '已完成')
})

test('减少动态模式在不同时间保持相同可见画面，不隐藏光球与连线', () => {
  const graph = buildNeuralGraph(initialData(TEST_PATHS.root), [{ sessionId: 'active', running: true }])
  const positions = clusterLayout(graph.nodes, graph.edges, 900, 700)
  const scene = { ...graph, positions, width: 900, height: 700, zoom: 1, pan: { x: 0, y: 0 }, selected: '', hovered: '' }
  const record = (time: number) => {
    const calls: unknown[] = []
    const gradient = () => ({ addColorStop: (...args: unknown[]) => calls.push(['stop', ...args]) })
    const ctx = new Proxy({}, {
      get: (_, key) => key === 'createRadialGradient' ? (...args: unknown[]) => { calls.push([key, ...args]); return gradient() } : (...args: unknown[]) => calls.push([key, ...args]),
      set: (_, key, value) => { if (typeof value !== 'object') calls.push(['set', key, value]); return true },
    }) as CanvasRenderingContext2D
    paintNeuralFrame(ctx, scene, time, false, true)
    assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'arc'))
    assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'quadraticCurveTo'))
    return calls
  }
  assert.deepEqual(record(0), record(40))
})
