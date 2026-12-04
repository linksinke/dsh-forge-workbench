import test from 'node:test'
import assert from 'node:assert/strict'
import { initialData, hydrate } from '../src/model/index.ts'
import { commands, executeCommand, parseCommand, validateCommandJournal, type CommandRuntime } from '../src/features/commands/commands.ts'
import { defaultWatchConfig, type WatchConfig } from '../src/features/operations/wechat-watch-model.ts'

function fixture() {
  let data = initialData('/synthetic-workbench')
  const config: Record<string, WatchConfig> = { wechat: defaultWatchConfig(), qq: defaultWatchConfig() }
  const calls = { save: 0, update: 0, poll: 0 }
  const runtime: CommandRuntime = {
    current: () => data,
    persist: async change => { calls.save++; data = change(data) },
    native: true,
    feeds: Object.fromEntries(['wechat', 'qq'].map(channel => [channel, {
      readConfig: () => config[channel],
      updateConfig: (next: WatchConfig) => { calls.update++; config[channel] = next; return true },
      poll: async () => { calls.poll++ }, events: [],
    }])) as CommandRuntime['feeds'],
  }
  return { runtime, config, calls, data: () => data, set: (value: typeof data) => { data = value } }
}
const watch = '/qq watch --name "合成客户 A" --kind contact'

test('创作指令沿用已保存场景并独立记账，不改变消息状态', async () => {
  const f = fixture()
  const calls: unknown[] = []
  f.runtime.creative = async (...input) => { calls.push(input); return { id: input[2], state: 'accepted', stage: 'reserved' } }
  const response = await executeCommand(parseCommand('/design submit --shape box --width 2 --color "#36a9c9"'), f.runtime, 'creative-1')
  assert.match(response.summary, /查询实际进度/)
  assert.deepEqual(calls, [['design.submit', { shape: 'box', width: '2', color: '#36a9c9' }, 'creative-1', f.data().sceneId]])
  assert.deepEqual(f.calls, { save: 0, update: 0, poll: 0 })
  assert.equal(f.data().commandJournal?.length || 0, 0)
  f.runtime.native = false
  await assert.rejects(executeCommand(parseCommand('/design status'), f.runtime, 'query'), /桌面程序/)
  assert.throws(() => parseCommand('/design submit --script code'), /未知参数/)
})

test('命令解析支持别名与引号内精确名称，并严格校验参数结构和边界', () => {
  assert.deepEqual(parseCommand(watch), { commandId: 'message.watch', args: { channel: 'qq', name: '合成客户 A', kind: 'contact' } })
  assert.equal(parseCommand('/message alias add --channel wechat --target A --alias B').commandId, 'message.alias.add')
  for (const invalid of ['/shell exec --cmd whoami', '/qq pause --channel wechat', '/qq watch --name A --kind person', '/message start', '/qq pause --extra x', '/qq watch --name "A', '/qq pause\n/work status', '/qq pause ; whoami', '/message status --channel wechat --channel qq', '/qq watch --name " " --kind contact', '/message status --channel']) assert.throws(() => parseCommand(invalid), invalid)
  assert.equal(new Set(commands.map(c => c.id)).size, commands.length)
})

test('查询不修改数据、不持久化、不轮询客户端，也不调用模型', async () => {
  const f = fixture()
  for (const command of ['/command list', '/command history', '/work status', '/issue list', '/workspace diagnose', '/message status', '/message names', '/message inbox', '/message connectors']) assert.ok((await executeCommand(parseCommand(command), f.runtime, 'query')).summary)
  assert.deepEqual(f.calls, { save: 0, update: 0, poll: 0 })
})

test('命令先保存再生效，渠道相互隔离，重复请求去重且拒绝编号冲突', async () => {
  const f = fixture()
  f.runtime.feeds.qq.updateConfig = next => { assert.equal(f.data().commandJournal?.[0].phase, 'prepared'); f.calls.update++; f.config.qq = next; return true }
  const request = parseCommand(watch)
  const result = await executeCommand(request, f.runtime, 'req1')
  assert.equal(result.receipt?.phase, 'applied')
  assert.equal(f.config.qq.rules.length, 1); assert.equal(f.config.wechat.rules.length, 0)
  await executeCommand(request, f.runtime, 'req1')
  assert.equal(f.calls.update, 1)
  await assert.rejects(executeCommand(parseCommand('/qq pause'), f.runtime, 'req1'), /内容已改变/)
  assert.ok(!JSON.stringify(f.data().commandJournal).includes('合成客户'))
})

test('持久化失败时不执行任何副作用', async () => {
  const f = fixture(); f.runtime.persist = async () => { throw new Error('disk full') }
  await assert.rejects(executeCommand(parseCommand(watch), f.runtime, 'req2'), /disk full/)
  assert.equal(f.calls.update, 0)
})

test('生效后保存失败仍保留准备态回执，重复请求不再次执行', async () => {
  const f = fixture(); const save = f.runtime.persist
  let n = 0
  f.runtime.persist = async change => { if (++n === 2) throw new Error('disk lost'); await save(change) }
  await assert.rejects(executeCommand(parseCommand(watch), f.runtime, 'req3'), /disk lost/)
  assert.equal(f.config.qq.rules.length, 1)
  const result = await executeCommand(parseCommand(watch), f.runtime, 'req3')
  assert.equal(result.receipt?.phase, 'prepared'); assert.equal(f.calls.update, 1)
})

test('配置更新失败标为结果不确定，重复请求不重放', async () => {
  const f = fixture(); f.runtime.feeds.qq.updateConfig = () => { f.calls.update++; return false }
  await assert.rejects(executeCommand(parseCommand(watch), f.runtime, 'req4'), /未应用/)
  assert.equal(f.data().commandJournal?.[0].phase, 'uncertain')
  await executeCommand(parseCommand(watch), f.runtime, 'req4'); assert.equal(f.calls.update, 1)
})

test('保存期间工作目录或并发配置变化时停止执行命令', async () => {
  for (const changeRoot of [true, false]) {
    const f = fixture(); const save = f.runtime.persist
    f.runtime.persist = async change => { await save(change); if (changeRoot) f.set({ ...f.data(), portableRoot: '/different' }); else f.config.qq = { ...f.config.qq, enabled: true } }
    await assert.rejects(executeCommand(parseCommand(watch), f.runtime, 'req5'), /目录或消息规则已改变/)
    assert.equal(f.calls.update, 0)
  }
})

test('原生检测拒绝预览环境，启动要求有效规则', async () => {
  const f = fixture(); f.runtime.native = false
  await assert.rejects(executeCommand(parseCommand('/qq detect'), f.runtime, 'read'), /预览/)
  await assert.rejects(executeCommand(parseCommand('/qq start'), f.runtime, 'start'), /原生/)
  f.runtime.native = true
  await executeCommand(parseCommand('/qq detect'), f.runtime, 'read'); assert.equal(f.calls.poll, 1)
})

test('命令别名与隔离共用精确名称服务，回执账重载后仍保持有效', async () => {
  const f = fixture()
  await executeCommand(parseCommand(watch), f.runtime, 'watch')
  await executeCommand(parseCommand('/qq alias add --target "合成客户 A" --alias "新备注"'), f.runtime, 'alias')
  await executeCommand(parseCommand('/qq isolate --name "新备注"'), f.runtime, 'isolate')
  await assert.rejects(executeCommand(parseCommand('/qq start'), f.runtime, 'start'), /有效、未隔离/)
  f.set(hydrate(JSON.parse(JSON.stringify(f.data())), '/synthetic-workbench'))
  const before = f.calls.update
  const receipt = await executeCommand(parseCommand('/qq isolate --name "新备注"'), f.runtime, 'isolate')
  assert.equal(receipt.receipt?.phase, 'applied'); assert.equal(f.calls.update, before)
  assert.ok(!JSON.stringify(f.data().commandJournal).includes('新备注'))
})

test('同一请求并发提交只执行一次，并仅保留一条回执', async () => {
  const f = fixture()
  const outcomes = await Promise.allSettled([executeCommand(parseCommand(watch), f.runtime, 'same'), executeCommand(parseCommand(watch), f.runtime, 'same')])
  assert.equal(outcomes.filter(v => v.status === 'fulfilled').length, 1)
  assert.equal(f.calls.update, 1); assert.equal(f.data().commandJournal?.length, 1)
})

test('回执数量有界且保留未核对记录，迁移拒绝损坏状态', async () => {
  const f = fixture(); await executeCommand(parseCommand(watch), f.runtime, 'seed')
  const seed = f.data().commandJournal![0]
  const pending = Array.from({ length: 300 }, (_, i) => ({ ...seed, requestId: `pending${i}`, phase: 'uncertain' as const }))
  f.set({ ...f.data(), commandJournal: pending })
  await assert.rejects(executeCommand(parseCommand('/qq pause'), f.runtime, 'overflow'), /回执账已满/)
  assert.equal(f.data().commandJournal!.length, 300)
  assert.throws(() => validateCommandJournal([...pending, seed]), /损坏/)
  assert.throws(() => validateCommandJournal([{ ...seed, argsHash: 'bad' }]), /字段无效/)
  assert.deepEqual(validateCommandJournal(undefined), [])
  assert.deepEqual(hydrate(initialData('/old'), '/old').commandJournal, [])
  assert.throws(() => hydrate({ ...f.data(), commandJournal: [{ ...seed, phase: 'done' }] }, '/synthetic-workbench'), /回执账字段无效/)
})
