import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { balanceAmount, balanceIsLow, balanceSummaryLabel, mergedBalanceWallets, type BalanceResult } from '../src/lib/account-balance-model.ts'

const require = createRequire(import.meta.url)
const { normalizeBalance, readKey, queryBalance } = require('../src-tauri/src/account-balance.cjs')
const official = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '36.840001', granted_balance: '0.00', topped_up_balance: '36.840001', ignored: 'private-field' }] }
async function fixture(run: (home: string, engineEntry: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-balance-'))
  try {
    // 模拟已有YAML依赖；JSON文档本身也属于有效YAML，测试关注凭据来源和白名单。
    await mkdir(path.join(root, 'node_modules/yaml'), { recursive: true })
    await writeFile(path.join(root, 'node_modules/yaml/index.js'), 'exports.parseDocument = text => ({ errors: [], toJS: () => JSON.parse(text) });')
    await run(root, path.join(root, 'engine.cjs'))
  } finally { await rm(root, { recursive: true, force: true }) }
}

test('服务商余额保留小数与多个币种，零余额可用，缺失或损坏值不能伪装零', () => {
  const parsed = normalizeBalance({ ...official, secret: 'never-return' })
  assert.equal(parsed.balances[0].total, '36.840001')
  assert.equal(JSON.stringify(parsed).includes('never-return'), false)
  assert.equal(JSON.stringify(parsed).includes('private-field'), false)
  const zero = normalizeBalance({ is_available: false, balance_infos: [{ currency: 'USD', total_balance: '0.00', granted_balance: '0', topped_up_balance: '0' }] })
  assert.equal(zero.available, false)
  assert.equal(balanceAmount(zero.balances[0].total, 'USD'), '$0.00')
  assert.equal(balanceAmount('36.840001', 'CNY'), '¥36.840001')
  assert.equal(balanceIsLow(zero.balances[0]), true)
  for (const bad of [{}, { ...official, balance_infos: [] }, { ...official, is_available: undefined }, { ...official, balance_infos: [{ ...official.balance_infos[0], total_balance: null }] }, { ...official, balance_infos: [...official.balance_infos, ...official.balance_infos] }]) assert.throws(() => normalizeBalance(bad))
})

test('多个模型账户按账户去重并按币种精确汇总，不跨币种隐含换算', () => {
  const result: Extract<BalanceResult, { status: 'ready' }> = {
    provider: 'DeepSeek', source: 'plugin', status: 'ready', available: true, balances: [],
    accounts: [
      { id: 'shared', provider: 'DeepSeek', models: ['chat', 'reasoner'], balances: [{ currency: 'CNY', total: '10.123456', granted: '1.2', toppedUp: '8.923456' }] },
      { id: 'shared', provider: 'DeepSeek', models: ['chat'], balances: [{ currency: 'CNY', total: '10.123456', granted: '1.2', toppedUp: '8.923456' }] },
      { id: 'second', provider: 'DeepSeek', models: ['coder'], balances: [{ currency: 'CNY', total: '2.876544', granted: '0.8', toppedUp: '2.076544' }, { currency: 'USD', total: '3.5', granted: '0', toppedUp: '3.5' }] },
    ],
  }
  const wallets = mergedBalanceWallets(result)
  assert.deepEqual(wallets, [
    { currency: 'CNY', total: '13', granted: '2', toppedUp: '11' },
    { currency: 'USD', total: '3.5', granted: '0', toppedUp: '3.5' },
  ])
  assert.equal(balanceSummaryLabel(wallets), '¥13.00 + US$3.50')
})

test('当前引擎已保存密钥优先于环境变量，缺失回退，损坏凭据不偷换账户', async () => fixture(async (home, entry) => {
  assert.equal(await readKey(home, entry, {}), null)
  assert.equal(await readKey(home, entry, { DEEPSEEK_API_KEY: 'env-fixture-key' }), 'env-fixture-key')
  await writeFile(path.join(home, '.credentials.yaml'), JSON.stringify({ refs: { DEEPSEEK_API_KEY: 'stored-fixture-key' } }))
  assert.equal(await readKey(home, entry, { DEEPSEEK_API_KEY: 'env-fixture-key' }), 'stored-fixture-key')
  await writeFile(path.join(home, '.credentials.yaml'), JSON.stringify({ refs: { DEEPSEEK_API_KEY: 42 } }))
  await assert.rejects(readKey(home, entry, { DEEPSEEK_API_KEY: 'env-fixture-key' }), /credentials/)
}))

test('只向固定官方端点发GET，禁止重定向，密钥与原始错误不进入返回值', async () => fixture(async (home, entry) => {
  let requests = 0
  const environment = { DEEPSEEK_API_KEY: 'fixture-secret-only' }
  const result = await queryBalance({ home, engineEntry: entry, environment, fetchImpl: async (url: string, options: RequestInit) => {
    requests++
    assert.equal(url, 'https://api.deepseek.com/user/balance')
    assert.equal(options.redirect, 'error')
    assert.equal((options.headers as Record<string, string>).Authorization, 'Bearer fixture-secret-only')
    return new Response(JSON.stringify(official))
  } })
  assert.equal(result.status, 'ready')
  assert.equal(requests, 1)
  assert.equal(JSON.stringify(result).includes(environment.DEEPSEEK_API_KEY), false)
  const failure = await queryBalance({ home, engineEntry: entry, environment, fetchImpl: async () => { throw Error(environment.DEEPSEEK_API_KEY) } })
  assert.equal(failure.code, 'network')
  assert.equal(JSON.stringify(failure).includes(environment.DEEPSEEK_API_KEY), false)
}))

test('未配置时不请求，鉴权/限流/无效响应和超大响应明确报错', async () => fixture(async (home, entry) => {
  const missing = await queryBalance({ home, engineEntry: entry, environment: {}, fetchImpl: async () => { assert.fail('未配置不应请求') } })
  assert.equal(missing.status, 'not-configured')
  const environment = { DEEPSEEK_API_KEY: 'fixture-key' }
  for (const status of [401, 403, 429, 500]) {
    const result = await queryBalance({ home, engineEntry: entry, environment, fetchImpl: async () => new Response('private error body', { status }) })
    assert.equal(result.code, 'http-' + status)
    assert.equal(JSON.stringify(result).includes('private error body'), false)
  }
  for (const body of ['{}', 'not-json', 'x'.repeat(70_000)]) {
    const result = await queryBalance({ home, engineEntry: entry, environment, fetchImpl: async () => new Response(body) })
    assert.equal(result.code, 'protocol')
  }
}))
