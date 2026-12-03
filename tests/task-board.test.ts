import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultTaskColumnWeights, normalizeTaskColumnWeights, resizeTaskColumnWidths, taskPriority } from '../src/features/planning/task-board.ts'

test('任务列宽非法或旧偏好回到三等分', () => {
  assert.deepEqual(normalizeTaskColumnWeights(null), defaultTaskColumnWeights)
  assert.deepEqual(normalizeTaskColumnWeights([1, -1, 1]), defaultTaskColumnWeights)
  assert.deepEqual(normalizeTaskColumnWeights([2, 1, 1]), [.5, .25, .25])
})

test('拖动分隔条只调整相邻两列并保留最小宽度', () => {
  assert.deepEqual(resizeTaskColumnWidths([300, 300, 300], 0, 50), [350 / 900, 250 / 900, 300 / 900])
  assert.deepEqual(resizeTaskColumnWidths([300, 300, 300], 1, 500), [300 / 900, 380 / 900, 220 / 900])
  assert.deepEqual(resizeTaskColumnWidths([180, 180, 180], 0, 100), [1 / 3, 1 / 3, 1 / 3])
})

test('旧任务没有紧急度时按不急处理', () => {
  assert.equal(taskPriority({}), 'normal')
  assert.equal(taskPriority({ priority: 'urgent' }), 'urgent')
})
