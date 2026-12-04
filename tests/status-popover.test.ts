import assert from 'node:assert/strict'
import test from 'node:test'
import { statusPopoverPosition } from '../src/app/layout/status-popover.ts'

test('底栏详情按实际按钮对齐并保留8px间距', () => {
  assert.deepEqual(statusPopoverPosition({ right: 1268, top: 692 }, { width: 420, height: 480 }, { width: 1280, height: 720 }), { left: 848, top: 204, maxHeight: 480 })
  assert.equal(statusPopoverPosition({ right: 80, top: 692 }, { width: 420, height: 300 }, { width: 1280, height: 720 }).left, 12)
  assert.equal(statusPopoverPosition({ right: 1200, top: 692 }, { width: 420, height: 300 }, { width: 1280, height: 720 }).left, 780)
})

test('窄窗口和低窗口详情保持视口内且不盖住状态栏', () => {
  const result = statusPopoverPosition({ right: 898, top: 372 }, { width: 420, height: 900 }, { width: 900, height: 400 })
  assert.deepEqual(result, { left: 468, top: 12, maxHeight: 352 })
  assert.equal(result.top + result.maxHeight, 372 - 8)
})
