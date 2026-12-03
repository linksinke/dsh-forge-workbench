import assert from 'node:assert/strict'
import test from 'node:test'
import { applyWatchSnapshot, classifyWechatMessage, defaultWatchConfig, emptyWatchMemory, parseWatchConfig, visibleWatchEvents, type WatchConfig, type WatchRow, type WatchSnapshot } from '../src/features/operations/wechat-watch-model.ts'

const config = (): WatchConfig => ({ ...defaultWatchConfig(), enabled: true, rules: [{ name: '示例客户', kind: 'contact', mentionsOnly: false }, { name: '示例群', kind: 'group', mentionsOnly: true }] })
const row = (change: Partial<WatchRow> = {}): WatchRow => ({ name: '示例客户', preview: '你好', kind: 'unknown', unread: null, unreadCount: null, mentionedMe: null, ...change })
const snapshot = (items: WatchRow[], change: Partial<WatchSnapshot> = {}): WatchSnapshot => ({ state: 'ready', reason: '', sourceSession: 'sample-only', sampledAt: '2026-12-03T02:00:00Z', partial: false, items, ...change })

test('默认暂停只读；损坏或多出的自动回复字段都不能授权发送', () => {
  assert.equal(defaultWatchConfig().enabled, false)
  assert.deepEqual(parseWatchConfig({ version: 1, enabled: true, rules: 'bad', isolated: [] }), defaultWatchConfig())
  const malicious = parseWatchConfig({ ...config(), autoReply: true, sendAllowed: true })
  assert.equal(Object.hasOwn(malicious, 'autoReply'), false)
  assert.equal(Object.hasOwn(malicious, 'sendAllowed'), false)
})

test('初次扫描不回放未知/已读历史，只收明确未读；重复快照不会刷屏', () => {
  const c = config()
  const initial = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row()]))
  assert.equal(initial.events.length, 0)
  const unread = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ unread: true, unreadCount: 3 })]))
  assert.equal(unread.events.length, 1)
  assert.equal(unread.events[0].signal, 'unread')
  assert.equal(applyWatchSnapshot(c, unread, snapshot([row({ unread: true, unreadCount: 3 })])).events.length, 1)
  assert.equal(applyWatchSnapshot(c, initial, snapshot([row({ unread: true })])).events.length, 1)
})

test('预览变化或未读数量增加提示新消息；未读数下降不生成新事件', () => {
  const c = config(), initial = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ unreadCount: 1 })]))
  const newer = applyWatchSnapshot(c, initial, snapshot([row({ preview: '新的问题', unreadCount: 2 })], { sampledAt: '2026-12-03T02:00:10Z' }))
  assert.equal(newer.events[0].signal, 'new')
  assert.equal(applyWatchSnapshot(c, newer, snapshot([row({ preview: '新的问题', unreadCount: 0 })])).events.length, 1)
  assert.equal(applyWatchSnapshot(c, initial, snapshot([row({ unreadCount: 2 })])).events.length, 1)
})

test('隔离优先于跟踪和@我；工作/家人内容不进入基线或观察记录', () => {
  for (const reason of ['work', 'family', 'other'] as const) {
    const c = { ...config(), isolated: [{ name: '示例客户', reason }] }
    const result = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ unread: true, mentionedMe: true })]))
    assert.deepEqual(result.events, [])
    assert.equal(Object.keys(result.previous).length, 0)
  }
  const visible = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot([row({ unread: true })]))
  assert.equal(visibleWatchEvents({ ...config(), isolated: [{ name: '示例客户', reason: 'family' }] }, visible.events).length, 0)
})

test('群聊只接受明确的本人提及标记，普通@文本和@所有人不冒充@我', () => {
  const c = config()
  for (const preview of ['@小明 你好', '[有人@所有人]开会', '[有人@我]文本本身不能当作可信标记']) {
    const result = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ name: '示例群', preview, unread: true })]))
    assert.equal(result.events.length, 0)
  }
  const result = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ name: '示例群', preview: '讨论事项', mentionedMe: true, unread: true })]))
  assert.equal(result.events[0].mention, 'me')
  assert.equal(result.events[0].kind, 'group')
  const baseline = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ name: '示例群', preview: '普通讨论' })]))
  assert.equal(applyWatchSnapshot(c, baseline, snapshot([row({ name: '示例群', preview: '新的提及', mentionedMe: true })])).events[0].mention, 'me')
})

test('陌生、重名、与声明会话类型冲突的项目不自动归属', () => {
  const result = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot([row({ unread: true }), row({ unread: true }), row({ name: '未跟踪的群', unread: true })]))
  assert.equal(result.events.length, 0)
  const mismatch = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot([row({ kind: 'group', unread: true })]))
  assert.equal(mismatch.events.length, 0)
})

test('受限快照不伪造新消息，进程会话变化后重新建立基线', () => {
  const initial = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot([row({ unread: true })]))
  assert.equal(applyWatchSnapshot(config(), initial, snapshot([], { state: 'accessibility-unavailable' })).events.length, 1)
  const restarted = applyWatchSnapshot(config(), initial, snapshot([row()], { sourceSession: 'another-process' }))
  assert.equal(restarted.events.length, 0)
})

test('语音、电话、表情、红包、文件和链接分类但不执行；记录不保留附件地址', () => {
  for (const [text, kind] of [['[语音] 20秒', 'voice'], ['[语音通话]', 'voice-call'], ['[视频通话]', 'video-call'], ['[动画表情]', 'sticker'], ['[微信红包]', 'red-packet'], ['[文件]财务.xlsx', 'file'], ['[链接]详情', 'link'], ['https://example.invalid/private', 'link'], ['[图片]', 'image'], ['[视频]', 'video'], ['123', 'text']] as const) {
    assert.equal(classifyWechatMessage(text), kind)
    const value = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot([row({ preview: text, unread: true })]))
    assert.equal(value.events[0].messageKind, kind)
    if (kind !== 'text') assert.equal(value.events[0].preview.includes('private') || value.events[0].preview.includes('财务.xlsx'), false)
  }
})

test('可见行暂时消失再出现不重复，暂停时也不会采集；设置名称做精确归一化', () => {
  const c = config(), initial = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ unread: true })]))
  const hidden = applyWatchSnapshot(c, initial, snapshot([]))
  assert.equal(applyWatchSnapshot(c, hidden, snapshot([row({ unread: true })])).events.length, 1)
  assert.equal(applyWatchSnapshot({ ...c, enabled: false }, emptyWatchMemory(), snapshot([row({ unread: true })])).events.length, 0)
  const normalized = parseWatchConfig({ ...c, isolated: [{ name: '  示例客户  ', reason: 'family' }] })
  assert.equal(applyWatchSnapshot(normalized, emptyWatchMemory(), snapshot([row({ unread: true })])).events.length, 0)
  const special = { ...c, rules: [{ name: '__proto__', kind: 'contact' as const, mentionsOnly: false }] }
  assert.equal(applyWatchSnapshot(special, emptyWatchMemory(), snapshot([row({ name: '__proto__' })])).events.length, 0)
})

test('系统通知以首次扫描为基线，后续新通知无需伪造未读；新加会话不回放旧通知', () => {
  const c = config()
  const source = { source: 'notifications' as const, sourceSession: 'notifications:sample' }
  const initial = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([row({ notificationId: 'old-id' })], source))
  assert.equal(initial.events.length, 0)
  const incoming = applyWatchSnapshot(c, initial, snapshot([row({ notificationId: 'new-id' })], source))
  assert.equal(incoming.events[0].signal, 'new')
  assert.equal(incoming.events[0].unreadCount, null)
  assert.equal(applyWatchSnapshot(c, incoming, snapshot([row({ notificationId: 'new-id' })], source)).events.length, 1)
  const expanded = { ...c, rules: [...c.rules, { name: '新增会话', kind: 'contact' as const, mentionsOnly: false }] }
  const baseline = applyWatchSnapshot(expanded, incoming, snapshot([row({ name: '新增会话', notificationId: 'pre-existing' })], source))
  assert.equal(baseline.events.some(event => event.name === '新增会话'), false)
  const after = applyWatchSnapshot(expanded, baseline, snapshot([row({ name: '新增会话', notificationId: 'next-id' })], source))
  assert.equal(after.events[0].name, '新增会话')
})

test('通知中的提及文字标为疑似，不能冒充平台核实的@本人，也不能绕过隔离', () => {
  const c = config(), source = { source: 'notifications' as const, sourceSession: 'notifications:sample' }
  const initial = applyWatchSnapshot(c, emptyWatchMemory(), snapshot([], source))
  const message = row({ name: '示例群', preview: '[有人@我] 一段通知', possibleMention: true, notificationId: 'new' })
  const value = applyWatchSnapshot(c, initial, snapshot([message], source))
  assert.equal(value.events[0].mention, 'possible')
  const blocked = { ...c, isolated: [{ name: '示例群', reason: 'work' as const }] }
  assert.equal(applyWatchSnapshot(blocked, initial, snapshot([message], source)).events.length, 0)
})
