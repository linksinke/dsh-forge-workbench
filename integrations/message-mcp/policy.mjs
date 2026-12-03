import { readFile, writeFile, rename, open, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { readPolicyValue } from './core.mjs'
import { addWatchAlias, nativeWatchConfig, parseWatchConfig, watchName } from '../../src/features/operations/wechat-watch-model.ts'

// Operator-only local entry. Deliberately absent from the MCP tool catalog.
const { values } = parseArgs({ strict: true, allowPositionals: false, options: { policy: { type: 'string' }, channel: { type: 'string' }, watch: { type: 'string' }, kind: { type: 'string' }, isolate: { type: 'string' }, target: { type: 'string' }, alias: { type: 'string' }, enable: { type: 'boolean' }, pause: { type: 'boolean' } } })
if (!values.policy || !['wechat', 'qq'].includes(values.channel)) throw new Error('需要 --policy 和 --channel wechat/qq')
const operations = ['watch', 'isolate', 'alias', 'enable', 'pause'].filter(key => values[key] !== undefined)
if (operations.length !== 1) throw new Error('一次只能执行一个明确的策略修改')
const path = resolve(values.policy), lockPath = `${path}.lock`, temp = resolve(dirname(path), `.message-policy-${randomUUID()}.tmp`)
const lock = await open(lockPath, 'wx')
try {
  const before = await readFile(path, 'utf8')
  const all = JSON.parse(before.replace(/^\uFEFF/, ''))
  let config = readPolicyValue(all, values.channel)
  const operation = operations[0]
  if (operation === 'watch') {
    if (!['contact', 'group'].includes(values.kind)) throw new Error('关注需要 --kind contact/group')
    const name = watchName(values.watch)
    if (config.rules.some(r => [r.name, ...(r.aliases || [])].includes(name))) throw new Error('完整名称已存在，请核对原规则')
    config = { ...config, rules: [...config.rules, { name, kind: values.kind, mentionsOnly: values.kind === 'group', identityId: randomUUID() }] }
  } else if (operation === 'isolate') {
    const name = watchName(values.isolate)
    config = { ...config, isolated: [...config.isolated.filter(r => r.name !== name), { name, reason: 'other' }] }
  } else if (operation === 'alias') config = addWatchAlias(config, values.target || '', values.alias, randomUUID())
  else config = { ...config, enabled: operation === 'enable' }
  config = parseWatchConfig(config, true)
  if (!nativeWatchConfig(config).rules.length) {
    if (operation === 'enable') throw new Error('没有有效、未隔离的关注规则，不能启用采集')
    config = { ...config, enabled: false }
  }
  nativeWatchConfig(config)
  all.channels[values.channel] = config
  if (await readFile(path, 'utf8') !== before) throw new Error('策略已被其他操作修改，未覆盖')
  await writeFile(`${path}.previous`, before, { mode: 0o600 })
  await writeFile(temp, JSON.stringify(all, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await rename(temp, path)
  process.stdout.write(JSON.stringify({ channel: values.channel, enabled: config.enabled, watched: config.rules.length, isolated: config.isolated.length, applied: true }) + '\n')
} finally {
  await lock.close(); await unlink(lockPath)
  await unlink(temp).catch(() => {})
}
