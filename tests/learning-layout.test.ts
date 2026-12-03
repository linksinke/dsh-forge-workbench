import test from 'node:test'
import assert from 'node:assert/strict'
import { clampLearningSidePercent, defaultLearningSidePercent, learningSidePercentFromPointer } from '../src/features/learning/learning-layout.ts'

test('学习页左右拖动保留官网与学习面板的最小可用宽度', () => {
  assert.equal(defaultLearningSidePercent, 37)
  assert.equal(clampLearningSidePercent(1200, 10), 370 / 1200 * 100)
  assert.equal(clampLearningSidePercent(1200, 90), 65)
  assert.equal(clampLearningSidePercent(800, 10), 45)
  assert.equal(clampLearningSidePercent(800, 90), 50)
})

test('学习页分隔条按指针位置计算右侧宽度', () => {
  assert.equal(learningSidePercentFromPointer(100, 1200, 820), 40)
  assert.equal(learningSidePercentFromPointer(100, 1200, 1200), 370 / 1200 * 100)
  assert.equal(learningSidePercentFromPointer(100, 1200, 200), 65)
})
