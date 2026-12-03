import assert from 'node:assert/strict'
import test from 'node:test'
import { pluginState, readPluginInventory, readSessionSkills } from '../src/features/system/extension-catalog.ts'

test('插件清单保留官方宿主与预设分组，按实际生命周期显示状态', async () => {
  const snapshot = { entries: [{ entryId: 'stopped', moduleName: 'native', enabled: false, fiberPhase: null }], agentPresets: [{ id: 'coding', isDefault: true, rows: [{ entryId: null, moduleName: 'tool', enabled: 'conditional', fiberPhase: null }] }] }
  const calls: unknown[] = []
  const result = await readPluginInventory(async <T>(method: string, args?: Record<string, unknown>) => { calls.push({ method, args }); return snapshot as T })
  assert.deepEqual(calls, [{ method: 'pluginInventory/list', args: {} }])
  assert.equal(result, snapshot)
  assert.equal(pluginState({ enabled: false, fiberPhase: 'active' }), '已停用')
  assert.equal(pluginState({ enabled: 'conditional', fiberPhase: null }), '按会话条件启用')
  assert.equal(pluginState({ enabled: true, fiberPhase: null }), '已启用 · 尚未挂载')
  assert.equal(pluginState({ enabled: true, fiberPhase: 'failed' }), '启动失败')
})

test('Skills 按所选会话寻址，保留仅用户调用与文件来源', async () => {
  const value = { skills: [{ name: 'review', description: '复盘', path: 'D:\\场景\\.agents\\skills\\review\\SKILL.md', modelInvocable: false }] }
  const calls: unknown[] = []
  const result = await readSessionSkills(async <T>(method: string, args?: Record<string, unknown>) => { calls.push({ method, args }); return value as T }, 'scene-session')
  assert.deepEqual(calls, [{ method: 'skills/list', args: { request: { sessionId: 'scene-session' } } }])
  assert.equal(result.skills[0].modelInvocable, false)
  assert.equal(result.skills[0].path, value.skills[0].path)
})

test('没有会话时不发送请求，官方读取失败不会伪造空清单', async () => {
  let count = 0
  const request = async <T>(): Promise<T> => { count++; throw new Error('gateway/internal') }
  await assert.rejects(readSessionSkills(request, ''), /请先选择已有会话/)
  assert.equal(count, 0)
  await assert.rejects(readSessionSkills(request, 'session'), /gateway\/internal/)
  await assert.rejects(readPluginInventory(request), /gateway\/internal/)
  assert.equal(count, 2)
})
