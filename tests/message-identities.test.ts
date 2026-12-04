import test from 'node:test'
import assert from 'node:assert/strict'
import { addWatchAlias, applyWatchSnapshot, defaultWatchConfig, emptyWatchMemory, isWatchIsolated, nativeWatchConfig, parseWatchConfig, watchRule, type WatchConfig, type WatchRow, type WatchSnapshot } from '../src/features/operations/wechat-watch-model.ts'
import { messageAddressKey, resolveMessageName } from '../src/features/operations/message-addresses.ts'
const config = (): WatchConfig => ({ ...defaultWatchConfig(), enabled: true, rules: [{ name: '合成客户', kind: 'contact', mentionsOnly: false }] })

test('别名重载后保留并唯一匹配，名称冲突不合并身份', () => {
  let c = addWatchAlias(config(), '合成客户', '新备注', 'local1')
  c = parseWatchConfig(JSON.parse(JSON.stringify(c)))
  assert.equal(watchRule(c, { name: '新备注', kind: 'contact' })?.identityId, 'local1')
  c.rules.push({ name: '另一人', kind: 'contact', mentionsOnly: false })
  assert.throws(() => addWatchAlias(c, '合成客户', '另一人', 'local2'), /另一条规则/)
  c.rules[1].aliases = ['新备注']
  assert.equal(watchRule(c, { name: '新备注', kind: 'contact' }), undefined)
  assert.ok(!nativeWatchConfig(c).rules.some(r => r.name === '新备注'))
})

test('原生读取前，隔离沿别名与相互冲突的身份关联传播', () => {
  const c = config(); c.rules[0].aliases = ['备注', '昵称']; c.rules.push({ name: '其他', aliases: ['昵称'], kind: 'contact', mentionsOnly: false }); c.isolated.push({ name: '备注', reason: 'family' })
  for (const name of ['合成客户', '备注', '昵称', '其他']) assert.equal(isWatchIsolated(c, name), true)
  assert.equal(nativeWatchConfig(c).rules.length, 0)
  assert.equal(nativeWatchConfig(c).isolated.length, 4)
})

test('多个别名行同时出现判为歧义，别名变化保留规范名称基线', () => {
  const c = addWatchAlias(config(), '合成客户', '新备注', 'local1')
  const row: WatchRow = { name: '合成客户', preview: 'old', kind: 'contact', unread: null, unreadCount: null, mentionedMe: null }
  const snap: WatchSnapshot = { channel: 'qq', state: 'ready', reason: '', sourceSession: 'same', sampledAt: 't1', partial: false, items: [row] }
  const baseline = applyWatchSnapshot(c, emptyWatchMemory(), snap, 'qq')
  const changed = applyWatchSnapshot(c, baseline, { ...snap, sampledAt: 't2', items: [{ ...row, name: '新备注', preview: 'new' }] }, 'qq')
  assert.equal(changed.events[0].name, '合成客户'); assert.equal(changed.events[0].observedName, '新备注')
  const ambiguous = applyWatchSnapshot(c, baseline, { ...snap, items: [{ ...row, preview: 'new', unread: true }, { ...row, name: '新备注', preview: 'new', unread: true }] }, 'qq')
  assert.equal(ambiguous.events.length, 0)
})

test('群聊强制仅关注提及，非法修改不能重置配置', () => {
  const c = config(); c.rules[0].kind = 'group'
  assert.equal(parseWatchConfig(c, true).rules[0].mentionsOnly, true)
  assert.throws(() => parseWatchConfig({ ...c, rules: Array(101).fill(c.rules[0]) }, true), /格式无效/)
})

test('平台身份区分账号、渠道与会话类型', () => {
  const address = { channel: 'qq' as const, accountId: 'accountA', kind: 'contact' as const, platformId: '42', nickname: '同名' }
  const addresses = [address, { ...address, accountId: 'accountB' }, { ...address, kind: 'group' as const }, { ...address, channel: 'wechat' as const }]
  assert.equal(new Set(addresses.map(messageAddressKey)).size, 4)
  assert.equal(resolveMessageName(addresses, 'qq', 'accountA', 'contact', '同名').state, 'unique')
  assert.equal(resolveMessageName([...addresses, { ...address, platformId: '43' }], 'qq', 'accountA', 'contact', '同名').state, 'ambiguous')
  assert.throws(() => messageAddressKey({ ...address, platformId: '' }), /身份不完整/)
})
