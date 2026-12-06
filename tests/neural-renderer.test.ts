import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData } from '../src/model/index.ts'
import { buildNeuralGraph, visibleNeuralGraph } from '../src/features/mission/neural-graph.ts'
import { createNeuralPainter } from '../src/features/mission/neural-renderer.ts'
import type { NeuralScene } from '../src/features/mission/neural-paint.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

function fixture() {
  const data = initialData(TEST_PATHS.root)
  data.tasks = Array.from({ length: 200 }, (_, i) => ({ id: `t${i}`, title: `任务${i}`, sceneId: data.scenes[i % 4].id, detail: '', status: 'doing', createdAt: '', updatedAt: '' }))
  return buildNeuralGraph(data, [])
}

test('160对象预算始终保留真实中枢与全部默认场景，选中截断节点不会替换场景', () => {
  const graph = fixture()
  for (const kind of ['all', 'task'] as const) {
    const { visible, edges } = visibleNeuralGraph(graph, kind, 'task:t199')
    assert.equal(visible.length, 160)
    assert.equal(visible.filter(node => node.kind === 'scene').length, 4)
    assert.ok(visible.some(node => node.id === 'workspace:root'))
    assert.ok(visible.some(node => node.id === 'task:t199'))
    const ids = new Set(visible.map(node => node.id))
    assert.ok(edges.every(edge => ids.has(edge.from) && ids.has(edge.to)))
    assert.equal(edges.filter(edge => edge.from.startsWith('scene:')).length, 155)
  }
})

function mockContext() {
  const calls: string[] = []
  const context = new Proxy({}, {
    get: (_, key) => key === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => { calls.push(String(key)) },
    set: () => true,
  }) as CanvasRenderingContext2D
  return { context, calls }
}

test('密集图平移和时间变化复用位图，主题/悬浮/拖节点/提高分辨率使缓存失效', () => {
  const selection = visibleNeuralGraph(fixture(), 'all')
  const scene: NeuralScene = { nodes: selection.visible, edges: selection.edges, positions: Object.fromEntries(selection.visible.map((node, i) => [node.id, { x: 50 + i % 10 * 70, y: 50 + Math.floor(i / 10) * 30 }])), width: 900, height: 700, zoom: 1, pan: { x: 0, y: 0 }, selected: '', hovered: '' }
  const layers: ReturnType<typeof mockContext>[] = []
  const paint = createNeuralPainter(() => { const layer = mockContext(); layers.push(layer); return { canvas: {} as CanvasImageSource, context: layer.context } })
  const target = mockContext()
  paint(target.context, scene, 0, false, false)
  assert.equal(layers.length, 2)
  assert.ok(layers[1].calls.filter(call => call === 'arc').length >= 160)
  target.calls.length = 0
  paint(target.context, { ...scene, pan: { x: 30, y: 10 } }, 1, false, false)
  assert.equal(layers.length, 2)
  assert.ok(target.calls.filter(call => call === 'arc').length <= 32)
  assert.equal(target.calls.filter(call => call === 'drawImage').length, 2)
  paint(target.context, { ...scene, zoom: 2.5 }, 2, false, false)
  assert.equal(layers.length, 3)
  const graphLayer = layers[2]
  const clears = () => graphLayer.calls.filter(call => call === 'clearRect').length
  assert.equal(clears(), 1)
  paint(target.context, { ...scene, positions: { ...scene.positions, 'task:t0': { x: 300, y: 300 } } }, 3, false, false)
  assert.equal(layers.length, 3)
  assert.equal(clears(), 2)
  paint(target.context, { ...scene, hovered: 'task:t0' }, 4, false, false)
  assert.equal(layers.length, 3)
  assert.equal(clears(), 3)
  paint(target.context, scene, 5, true, false)
  assert.equal(layers.length, 3)
  assert.equal(clears(), 4)
  for (let i = 0; i < 60; i++) paint(target.context, { ...scene, positions: { ...scene.positions, 'task:t0': { x: i, y: 300 } } }, 6 + i / 60, true, false)
  assert.equal(layers.length, 3)
  assert.equal(clears(), 64)
  paint(target.context, { ...scene, width: 1000 }, 8, true, false)
  assert.equal(layers.length, 5)
})

test('减少动态时密集图无传播粒子，同一场景不同时间主画布操作不变', () => {
  const { visible: nodes, edges } = visibleNeuralGraph(fixture(), 'all')
  const scene: NeuralScene = { nodes, edges, positions: Object.fromEntries(nodes.map((node, i) => [node.id, { x: i * 3, y: i * 2 }])), width: 900, height: 700, zoom: 1, pan: { x: 0, y: 0 }, selected: '', hovered: '' }
  const paint = createNeuralPainter(() => ({ canvas: {} as CanvasImageSource, context: mockContext().context }))
  const target = mockContext()
  paint(target.context, scene, 0, false, true)
  const initial = [...target.calls]
  target.calls.length = 0
  paint(target.context, scene, 40, false, true)
  assert.deepEqual(target.calls, initial)
  assert.ok(target.calls.filter(call => call === 'arc').length <= 16)
})

test('超高分辨率图层可低于1倍采样，放大与尺寸变化不突破约1200万像素预算', () => {
  const nodes = fixture().nodes.slice(0, 61)
  const scene: NeuralScene = { nodes, edges: [], positions: Object.fromEntries(nodes.map(node => [node.id, { x: 200, y: 200 }])), width: 10000, height: 6000, zoom: 2.5, pan: { x: 0, y: 0 }, selected: '', hovered: '' }
  const dimensions: number[][] = []
  const paint = createNeuralPainter((width, height) => { dimensions.push([Math.ceil(width), Math.ceil(height)]); return { canvas: {} as CanvasImageSource, context: mockContext().context } })
  paint(mockContext().context, scene, 0, false, false)
  assert.ok(dimensions[1][0] * dimensions[1][1] <= 12_020_000)
  assert.ok(dimensions[1][0] < scene.width)
  paint(mockContext().context, { ...scene, width: 12000 }, 1, false, false)
  assert.ok(dimensions[3][0] * dimensions[3][1] <= 12_020_000)
})
