import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultBrainLayout, paneExtent, parseBrainLayout } from '../src/features/mission/brain-layout.ts'

test('布局同时恢复用户宽高和开合状态，缺失或损坏记录使用初值', () => {
  const saved = { ...defaultBrainLayout, dockWidth: 620, quickChatHeight: 286, monitorHeight: 240, dockCollapsed: true, quickChatOpen: true }
  assert.deepEqual(parseBrainLayout(JSON.stringify(saved)), saved)
  for (const value of [null, '', 'not-json', '{"version":2}']) assert.deepEqual(parseBrainLayout(value), defaultBrainLayout)
  const invalid = parseBrainLayout('{"version":1,"dockWidth":-1,"quickChatHeight":"300","monitorHeight":99999,"dockCollapsed":"true"}')
  assert.deepEqual(invalid, defaultBrainLayout)
})

test('收起展开不改偏好；小窗口限制实际宽度，恢复窗口后恢复原宽度', () => {
  const preference = 700
  const original = paneExtent(preference, 1440, 26, 360, 280, .52)
  assert.equal(original.value, preference)
  const narrow = paneExtent(preference, 900, 26, 360, 280, .52)
  assert.equal(narrow.value, 594)
  assert.equal(paneExtent(preference, 1440, 26, 360, 280, .52).value, preference)
})

test('高度按内容区约束，极小窗口和暂时隐藏不会产生负尺寸或溢出', () => {
  for (const total of [0, 100, 350, 578, 1000]) {
    const pane = paneExtent(300, total, 8, 180, 160, .46)
    assert.ok(pane.value >= 0)
    assert.ok(pane.value <= Math.max(0, total - 8))
    assert.ok(pane.value >= pane.min && pane.value <= pane.max)
  }
  assert.equal(paneExtent(null, 1000, 9, 130, 180, .36).value, 991 * .36)
  assert.equal(paneExtent(240, 578, 9, 130, 180, .36).value, 240)
})
