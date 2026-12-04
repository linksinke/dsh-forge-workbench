import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error Standalone runtime is intentionally separate from frontend.
import { policyStore } from '../integrations/local-mcp/policy.mjs'
// @ts-expect-error Standalone runtime is intentionally separate from frontend.
import { createDesktopService, validate } from '../integrations/desktop-mcp/core.mjs'
// @ts-expect-error Standalone runtime is intentionally separate from frontend.
import { createService } from '../integrations/creative-mcp/core.mjs'

test('新安装两个能力默认关闭，已有Blender配置保留启用且桌面仍关闭', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-mcp-default-'))
  const policy = await policyStore(root)
  assert.equal((await policy.read()).blender.enabled, false)
  assert.equal((await policy.read()).desktop.enabled, false)
  await mkdir(join(root, 'data/creative'))
  await writeFile(join(root, 'data/creative/creative-tools.local.json'), '{}')
  assert.equal((await policy.read()).blender.enabled, true)
  assert.equal((await policy.read()).desktop.enabled, false)
})

test('桌面开关跨服务生效，关闭拒绝旧连接调用，模型接口没有设置入口', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-mcp-toggle-'))
  const policy = await policyStore(root)
  let calls = 0
  const service = await createDesktopService(root, async () => { calls++; return { performed: true } })
  await assert.rejects(service.dispatch('windows'), /CAPABILITY_DISABLED/)
  await policy.update({ ability: 'desktop', enabled: true })
  await service.dispatch('windows')
  await policy.update({ ability: 'desktop', enabled: false })
  await assert.rejects(service.dispatch('windows'), /CAPABILITY_DISABLED/)
  await assert.rejects(service.dispatch('set', { enabled: true }), /UNKNOWN_ACTION/)
  assert.equal(calls, 1)
  assert.equal((await (await policyStore(root)).read()).desktop.enabled, false)
})

test('关闭等待在途原子操作完成，排队请求不能越过关闭再开启', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-mcp-race-'))
  const policy = await policyStore(root)
  await policy.update({ ability: 'desktop', enabled: true })
  let entered!: () => void, finish!: () => void
  const started = new Promise<void>(ok => { entered = ok })
  const gate = new Promise<void>(ok => { finish = ok })
  const running = policy.guard('desktop', async () => { entered(); await gate })
  await started
  let closed = false
  const closing = policy.update({ ability: 'desktop', enabled: false }).then(() => { closed = true })
  await new Promise(ok => setTimeout(ok, 40))
  assert.equal(closed, false)
  finish(); await running; await closing
  const token = (await policy.read()).desktop.generation
  await policy.update({ ability: 'desktop', enabled: true })
  await assert.rejects(policy.permit('desktop', token), /CAPABILITY_REVOKED/)
})

test('Blender关闭阻止新建和旧代任务，保留配置、查询与作品记录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-mcp-blender-'))
  const service = await createService(root)
  await service.dispatch('configure', { workspace: root })
  const policy = service.policy
  await policy.update({ ability: 'blender', enabled: true })
  const generation = (await policy.read()).blender.generation
  await policy.update({ ability: 'blender', enabled: false })
  await assert.rejects(service.dispatch('submit', { request: 'closed' }), /CAPABILITY_DISABLED/)
  await assert.rejects(policy.permit('blender', generation), /CAPABILITY_DISABLED/)
  assert.equal((await service.dispatch('status')).enabled, false)
  assert.deepEqual((await service.dispatch('list')).jobs, [])
  assert.equal(JSON.parse(await readFile(join(root, 'data/creative/creative-tools.local.json'), 'utf8')).workspaces.default, root)
})

test('损坏策略失败关闭且禁止未知字段、脚本和任意组合键', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-mcp-invalid-'))
  const policy = await policyStore(root)
  await assert.rejects(policy.update({ ability: 'desktop', enabled: 'yes' }), /INVALID_ARGUMENT/)
  await writeFile(join(root, 'data/local-mcp/policy.local.json'), '{broken')
  await assert.rejects(policy.permit('desktop'), /POLICY_INVALID/)
  for (const [action, input] of [
    ['exec', { command: 'anything' }], ['windows', { shell: 'anything' }],
    ['click', { window: '1:2:3', x: -1, y: 2 }], ['type', { window: '1:2:3', text: 'hello\n' }],
    ['key', { window: '1:2:3', key: 'WIN+R' }], ['focus', { window: '1' }],
  ] as const) assert.throws(() => validate(action, input))
})
