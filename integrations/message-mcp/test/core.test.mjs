import test from 'node:test'
import assert from 'node:assert/strict'
import { createObserver, callObserverTool, readPolicyValue, toolDefinitions } from '../core.mjs'
import { defaultWatchConfig, nativeWatchConfig } from '../../../src/features/operations/wechat-watch-model.ts'

function fixture() {
  let policy = { ...defaultWatchConfig(), enabled: true, rules: [{ name: '合成客户', aliases: ['新备注'], kind: 'contact', mentionsOnly: false }] }
  let calls = 0, text = '合成旧消息', inputs = []
  const observer = createObserver({ channel: 'qq', policyPath: '/synthetic-only', read: async () => policy, nativeRead: async config => {
    calls++; inputs.push(config); const native = nativeWatchConfig(config)
    return { channel: 'qq', state: 'ready', source: 'uia', reason: '', sourceSession: 'fixed', sampledAt: String(calls), partial: true, items: config.enabled && native.rules.length ? [{ name: '新备注', kind: 'contact', preview: text, unread: null, unreadCount: null, mentionedMe: null }] : [] }
  } })
  return { observer, calls: () => calls, inputs, set: value => { policy = value }, policy: () => policy, text: value => { text = value } }
}
test('MCP catalog contains only bounded read tools, no arbitrary argument/target widening', async () => {
  const f = fixture()
  assert.deepEqual(toolDefinitions.map(t => t.name), ['message_status', 'message_poll', 'message_events'])
  assert.ok(toolDefinitions.every(t => t.annotations.readOnlyHint && t.inputSchema.additionalProperties === false))
  for (const tool of ['send_message', 'configure', 'run_shell']) await assert.rejects(callObserverTool(f.observer, tool, {}), /没有发送/)
  await assert.rejects(callObserverTool(f.observer, 'message_poll', { name: '未知用户' }), /不接受参数/)
  assert.equal(f.calls(), 0)
})
test('status never supplies watched names or bodies to native reader; events do not poll', async () => {
  const f = fixture()
  const status = await f.observer.status()
  assert.equal(f.inputs[0].enabled, false); assert.deepEqual(f.inputs[0].rules, [])
  assert.equal(status.sendsSupported, false); assert.equal(status.trackedRules, 1)
  assert.ok(!JSON.stringify(status).includes('合成客户'))
  await f.observer.events(); assert.equal(f.calls(), 1)
})
test('new-message baseline, alias canonicalization and dynamic isolation purge', async () => {
  const f = fixture()
  assert.deepEqual((await f.observer.poll()).events, [])
  f.text('合成新消息')
  assert.equal((await f.observer.poll()).events[0].name, '合成客户')
  f.set({ ...f.policy(), isolated: [{ name: '新备注', reason: 'family' }] })
  assert.deepEqual((await f.observer.events()).events, [])
  const before = f.calls(); assert.equal((await f.observer.poll()).state, 'paused'); assert.equal(f.calls(), before)
})
test('paused/invalid/changed policies fail closed and cannot leak cached results', async () => {
  const f = fixture()
  await f.observer.poll(); f.text('new'); await f.observer.poll()
  f.set({ ...f.policy(), enabled: false })
  assert.deepEqual((await f.observer.events()).events, [])
  assert.throws(() => readPolicyValue({ version: 1, channels: { qq: { enabled: true } } }, 'qq'))
  let policy = { ...defaultWatchConfig(), enabled: true, rules: [{ name: 'A', kind: 'contact', mentionsOnly: false }] }
  const observer = createObserver({ channel: 'qq', policyPath: '/synthetic-only', read: async () => policy, nativeRead: async () => { policy = { ...policy, enabled: false }; return { channel: 'qq', state: 'ready', items: [], sourceSession: '', sampledAt: '', partial: true } } })
  await assert.rejects(observer.poll(), /策略已改变/)
  assert.deepEqual((await observer.events()).events, [])
})
test('channel mix-up rejected and closed observer refuses poll', async () => {
  const policy = { ...defaultWatchConfig(), enabled: true, rules: [{ name: 'A', kind: 'contact', mentionsOnly: false }] }
  const observer = createObserver({ channel: 'qq', policyPath: '/synthetic-only', read: async () => policy, nativeRead: async () => ({ channel: 'wechat', state: 'ready', items: [{ name: 'A', kind: 'contact', preview: 'wrong channel', unread: true }], sourceSession: 'x', sampledAt: '1', partial: true }) })
  assert.deepEqual((await observer.poll()).events, [])
  observer.close(); await assert.rejects(observer.poll(), /已关闭/)
})
test('policy read failure purges all cached bodies and does not poll', async () => {
  let fail = false, text = 'old', calls = 0
  const policy = { ...defaultWatchConfig(), enabled: true, rules: [{ name: 'A', kind: 'contact', mentionsOnly: false }] }
  const observer = createObserver({ channel: 'qq', policyPath: '/synthetic-only', read: async () => { if (fail) throw new Error('disk'); return policy }, nativeRead: async () => { calls++; return { channel: 'qq', state: 'ready', sourceSession: 'x', sampledAt: String(calls), partial: true, items: [{ name: 'A', kind: 'contact', preview: text, unread: null, unreadCount: null, mentionedMe: null }] } } })
  await observer.poll(); text = 'new'; assert.equal((await observer.poll()).events.length, 1)
  fail = true; await assert.rejects(observer.events(), /已停止采集并清空内存/)
  await assert.rejects(observer.poll(), /已停止采集并清空内存/); assert.equal(calls, 2)
  fail = false; assert.deepEqual((await observer.events()).events, [])
})
test('single-channel concurrent polls have one native call; cancellation discards results', async () => {
  let done, calls = 0
  const policy = { ...defaultWatchConfig(), enabled: true, rules: [{ name: 'A', kind: 'contact', mentionsOnly: false }] }
  const observer = createObserver({ channel: 'wechat', policyPath: '/synthetic-only', read: async () => policy, nativeRead: async () => { calls++; return await new Promise(resolve => { done = resolve }) } })
  const controller = new AbortController(), first = observer.poll(controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(observer.poll(), /正在检测/); assert.equal(calls, 1)
  await assert.rejects(observer.status(), /正在检测/); assert.equal(calls, 1)
  controller.abort()
  done({ channel: 'wechat', state: 'ready', sourceSession: 'x', sampledAt: '1', partial: true, items: [{ name: 'A', kind: 'contact', preview: 'must discard', unread: true, unreadCount: 1, mentionedMe: null }] })
  await assert.rejects(first, /策略已改变或检测已取消/)
  assert.deepEqual((await observer.events()).events, [])
})
