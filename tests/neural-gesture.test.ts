import assert from 'node:assert/strict'
import test from 'node:test'
import { isNodeClick, nodeGesture } from '../src/features/mission/neural-gesture.ts'

const down = { clientX: 50, clientY: 80, screenX: 500, screenY: 400, pointerId: 1, button: 0 }

test('节点短点击仍可选择，漏掉move的拖动不能打开详情', () => {
  const start = nodeGesture(down, 100)
  assert.equal(isNodeClick(start, { ...down, clientX: 52 }, false, 200), true)
  assert.equal(isNodeClick(start, { ...down, clientX: 90 }, false, 200), false)
  assert.equal(isNodeClick(start, down, true, 200), false)
})

test('移动窗口、长按、其他指针和非左键均不触发节点', () => {
  const start = nodeGesture(down, 100)
  for (const end of [{ ...down, screenX: 650 }, { ...down, pointerId: 2 }, { ...down, button: 1 }]) assert.equal(isNodeClick(start, end, false, 200), false)
  assert.equal(isNodeClick(start, down, false, 900), false)
  assert.equal(isNodeClick(nodeGesture({ ...down, button: 1 }, 100), down, false, 200), false)
})
