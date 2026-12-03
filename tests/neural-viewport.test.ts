import assert from 'node:assert/strict'
import test from 'node:test'
import { boundedPan, neuralScreenPoint, nodeDetailPosition, wheelZoomFactor, zoomNeuralAt } from '../src/features/mission/neural-viewport.ts'

test('滚轮围绕鼠标定位缩放，缩放前后鼠标下的世界坐标不变', () => {
  const view = { zoom: .8, pan: { x: 28, y: -32 } }
  const cursor = { x: 630, y: 270 }, width = 1000, height = 700
  const next = zoomNeuralAt(view, 1.4, cursor, width, height)
  const world = (v: typeof view) => ({ x: (cursor.x - width / 2 - v.pan.x) / v.zoom, y: (cursor.y - height / 2 - v.pan.y) / v.zoom })
  assert.ok(Math.abs(world(view).x - world(next).x) < 1e-10)
  assert.ok(Math.abs(world(view).y - world(next).y) < 1e-10)
})

test('连续滚轮可累计，缩放限定35%-250%，触及极限不漂移', () => {
  const cursor = { x: 500, y: 350 }
  let view = { zoom: 1, pan: { x: 0, y: 0 } }
  for (let i = 0; i < 200; i++) view = zoomNeuralAt(view, view.zoom * wheelZoomFactor(-100, 0, 700), cursor, 1000, 700)
  assert.equal(view.zoom, 2.5)
  assert.deepEqual(zoomNeuralAt(view, 4, cursor, 1000, 700), view)
  for (let i = 0; i < 200; i++) view = zoomNeuralAt(view, view.zoom * wheelZoomFactor(100, 0, 700), cursor, 1000, 700)
  assert.equal(view.zoom, .35)
  assert.deepEqual(view.pan, { x: 0, y: 0 })
})

test('触控板像素、鼠标行滚动、整页滚动方向一致且限制突发', () => {
  assert.equal(wheelZoomFactor(1, 1, 700), wheelZoomFactor(16, 0, 700))
  assert.equal(wheelZoomFactor(1, 2, 200), wheelZoomFactor(200, 0, 700))
  assert.ok(wheelZoomFactor(-1, 0, 700) > 1)
  assert.ok(wheelZoomFactor(1, 0, 700) < 1)
  assert.equal(wheelZoomFactor(10000, 0, 700), wheelZoomFactor(240, 0, 700))
})

test('任意平移保留图面可达边界，尺寸与缩放改变时不出现无限偏移', () => {
  for (const zoom of [.35, 1, 2.5]) {
    const pan = boundedPan({ x: 1e6, y: -1e6 }, zoom, 470, 700)
    assert.ok(235 + pan.x - 235 * zoom <= 470 - 40 + 1e-9)
    assert.ok(350 + pan.y + 350 * zoom >= 40 - 1e-9)
    assert.deepEqual(boundedPan(pan, zoom, 470, 700), pan)
  }
})

test('节点详情使用与画布一致的缩放和平移坐标', () => {
  assert.deepEqual(
    neuralScreenPoint({ x: 300, y: 180 }, { zoom: 1.5, pan: { x: 40, y: -20 } }, 1000, 700),
    { x: 240, y: 75 },
  )
})

test('节点详情跟随锚点并在左右侧和窄画布内自动避让', () => {
  const panel = { width: 310, height: 260 }, canvas = { width: 1000, height: 700 }
  assert.deepEqual(nodeDetailPosition({ x: 200, y: 300 }, panel, canvas), { x: 216, y: 268 })
  assert.deepEqual(nodeDetailPosition({ x: 900, y: 300 }, panel, canvas), { x: 574, y: 268 })
  const narrow = nodeDetailPosition({ x: 220, y: 40 }, { width: 430, height: 380 }, { width: 470, height: 420 })
  assert.deepEqual(narrow, { x: 12, y: 28 })
  assert.deepEqual(nodeDetailPosition({ x: 150, y: 360 }, panel, { width: 359, height: 971 }), { x: 12, y: 376 })
  assert.deepEqual(nodeDetailPosition({ x: 150, y: 820 }, panel, { width: 359, height: 971 }), { x: 12, y: 544 })
})
