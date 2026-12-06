import assert from 'node:assert/strict'
import test from 'node:test'
import { applyWatchSnapshot, classifyWechatMessage, defaultWatchConfig, emptyWatchMemory, isChannelIsolated, watchStorageKey, type WatchConfig, type WatchSnapshot } from '../src/features/operations/wechat-watch-model.ts'
import { hydrate, initialData } from '../src/model/index.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const config = (): WatchConfig => ({ ...defaultWatchConfig(), enabled: true, rules: [{ name: '虚构同名会话', kind: 'contact', mentionsOnly: false }] })
const snapshot = (preview: string, channel: 'wechat' | 'qq' = 'qq'): WatchSnapshot => ({ channel, state: 'ready', reason: '', source: 'uia', sourceSession: `${channel}:fixture`, sampledAt: '2026-12-03T03:00:00Z', partial: false, items: [{ name: '虚构同名会话', preview, kind: 'unknown', unread: null, unreadCount: null, mentionedMe: null }] })

test('QQ与微信同名会话独立隔离；不影响其他渠道', () => {
  const policies = { wechat: config(), qq: { ...config(), isolated: [{ name: '虚构同名会话', reason: 'family' as const }] } }
  assert.equal(isChannelIsolated(policies, 'qq', '虚构同名会话'), true)
  assert.equal(isChannelIsolated(policies, 'wechat', '虚构同名会话'), false)
  assert.equal(isChannelIsolated(policies, 'other', '虚构同名会话'), false)
  const result = applyWatchSnapshot(policies.qq, emptyWatchMemory(), snapshot('隔离内容'), 'qq')
  assert.deepEqual(result.events, [])
  assert.deepEqual(Object.keys(result.previous), [])
})

test('保留微信旧配置键，QQ使用独立持久化键', () => {
  const normalizedRoot = TEST_PATHS.root.replaceAll('\\', '/')
  assert.equal(watchStorageKey(TEST_PATHS.root, 'wechat'), `forge:wechat-watch:v1:${normalizedRoot}`)
  assert.notEqual(watchStorageKey(normalizedRoot, 'wechat'), watchStorageKey(normalizedRoot, 'qq'))
})

test('跨渠道或缺少来源标签的快照拒绝导入', () => {
  const memory = emptyWatchMemory()
  assert.deepEqual(applyWatchSnapshot(config(), memory, snapshot('错误渠道', 'wechat'), 'qq'), memory)
  assert.deepEqual(applyWatchSnapshot(config(), memory, { ...snapshot('未知渠道'), channel: undefined }, 'qq'), memory)
})

test('QQ首次预览只建基线，后续变化不推测未读，微信同名历史保持独立', () => {
  const qq = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot('旧预览'), 'qq')
  const wechat = applyWatchSnapshot(config(), emptyWatchMemory(), snapshot('微信预览', 'wechat'), 'wechat')
  assert.equal(qq.events.length, 0)
  const newer = applyWatchSnapshot(config(), qq, snapshot('新预览'), 'qq')
  assert.equal(newer.events.length, 1)
  assert.equal(newer.events[0].unreadCount, null)
  assert.equal(newer.events[0].mention, 'unknown')
  assert.equal(wechat.events.length, 0)
  assert.equal(wechat.previous['虚构同名会话'].preview, '微信预览')
  assert.equal(applyWatchSnapshot(config(), newer, snapshot('新预览'), 'qq').events.length, 1)
})

test('QQ通知首次不回放；后续通知ID变化才记录，群聊文字提及仅疑似', () => {
  const c: WatchConfig = { ...config(), rules: [{ ...config().rules[0], kind: 'group', mentionsOnly: true }] }
  const first = { ...snapshot('[有人@我]讨论'), source: 'notifications' as const }
  first.items[0] = { ...first.items[0], notificationId: 'fixture-1', possibleMention: true }
  const memory = applyWatchSnapshot(c, emptyWatchMemory(), first, 'qq')
  assert.equal(memory.events.length, 0)
  const second = { ...first, items: [{ ...first.items[0], notificationId: 'fixture-2' }] }
  const result = applyWatchSnapshot(c, memory, second, 'qq')
  assert.equal(result.events[0].mention, 'possible')
  assert.equal(result.events[0].unreadCount, null)
})

test('QQ特殊类型仅保留标签，不把附件地址带进观察记录', () => {
  const cases = { '[QQ红包]示例': 'red-packet', '[原创表情]示例': 'sticker', '[文件]示例.zip': 'file', '[语音]20秒': 'voice', '[语音通话]示例': 'voice-call', '[视频通话]示例': 'video-call', '[链接]https://example.com': 'link' } as const
  for (const [preview, kind] of Object.entries(cases)) {
    assert.equal(classifyWechatMessage(preview), kind)
    const result = applyWatchSnapshot(config(), emptyWatchMemory(), { ...snapshot(preview), items: [{ ...snapshot(preview).items[0], unread: true }] }, 'qq')
    assert.equal(result.events[0].messageKind, kind)
    assert.equal(result.events[0].preview.includes('示例'), false)
    assert.equal(result.events[0].preview.includes('https://'), false)
  }
})

test('手工QQ待办可保存恢复，旧微信渠道兼容', () => {
  const state = initialData(TEST_PATHS.root)
  state.operations.messages.push({ id: 'fixture', channel: 'qq', customerId: '', sender: '虚构同名会话', summary: '手工待办', intent: '', risk: 'L2', isGroup: false, state: 'pending', draft: '', receivedAt: '', updatedAt: '' })
  assert.equal(hydrate(state, TEST_PATHS.root).operations.messages[0].channel, 'qq')
  state.operations.messages[0].channel = 'wechat'
  assert.equal(hydrate(state, TEST_PATHS.root).operations.messages[0].channel, 'wechat')
})
