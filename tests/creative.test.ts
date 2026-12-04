import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error Standalone Node integration intentionally has no frontend dependency.
import { createService, recipe, safeDirectory, atomicJson, validateArtifacts } from '../integrations/creative-mcp/core.mjs'

test('建模配方拒绝脚本、非有限数值和越界尺寸', () => {
  assert.equal(recipe({}).shape, 'box')
  assert.equal(recipe({ color: '#AAbbCC' }).color, '#aabbcc')
  for (const bad of [{ script: 'print(1)' }, { width: NaN }, { width: 0 }, { height: 21 }, { bevel: 2 }, { color: 'red' }, { shape: 'python' }]) assert.throws(() => recipe(bad))
})

test('建模目录拒绝上级跳转和符号链接或联接点越界', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-creative-boundary-'))
  const outside = await mkdtemp(join(tmpdir(), 'forge-creative-outside-'))
  await assert.rejects(safeDirectory(root, '../escape'))
  await symlink(outside, join(root, 'creative-output'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(safeDirectory(root, 'creative-output/job'), /UNSAFE_DIRECTORY/)
})

test('建模请求校验标识和幂等冲突，丢失心跳或取消不会重放', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-creative-ledger-'))
  const workspace = await mkdtemp(join(tmpdir(), 'forge-creative-workspace-'))
  const service = await createService(root)
  await service.dispatch('configure', { workspace, name: 'default' })
  await assert.rejects(service.dispatch('submit', { request: '../bad' }))
  await assert.rejects(service.dispatch('submit', { request: 'fresh', workspace: 'missing' }), /WORKSPACE_NOT_CONFIGURED/)
  const spec = recipe({})
  const { hash } = await import('../integrations/creative-mcp/core.mjs')
  const requestHash = hash(JSON.stringify({ workspace, recipe: spec }))
  const original = { version: 1, id: 'same', token: 'owned-token', requestHash, workspace, output: join(workspace, 'creative-output/same'), recipe: spec, state: 'running', heartbeat: new Date(Date.now()-60000).toISOString() }
  await atomicJson(join(service.jobs, 'same.json'), original)
  assert.equal((await service.dispatch('submit', { request: 'same' })).state, 'uncertain')
  await assert.rejects(service.dispatch('submit', { request: 'same', recipe: { height: 2 } }), /REQUEST_CONFLICT/)
  assert.equal((await service.dispatch('cancel', { job: 'same' })).state, 'uncertain')
  await assert.rejects(readFile(join(service.jobs, 'same.cancel')))
  assert.equal(JSON.parse(await readFile(join(service.jobs, 'same.json'), 'utf8')).state, 'running')
  await assert.rejects(service.dispatch('job', { job: 'same', script: 'run' }), /INVALID_ARGUMENT/)
})

test('跨进程忙锁阻止新建，损坏产物不能登记完成', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-creative-busy-'))
  const service = await createService(root)
  const fake = join(root, process.platform === 'win32' ? 'blender.exe' : 'blender')
  await writeFile(fake, 'not executed')
  await service.dispatch('configure', { blender: fake, workspace: root })
  await mkdir(service.lockPath)
  await assert.rejects(service.dispatch('submit', { request: 'busy' }), /EXECUTOR_BUSY/)
  await assert.rejects(readFile(join(service.jobs, 'busy.json')))
  await writeFile(join(root, 'model.blend'), 'INVALID BLEND DATA')
  await assert.rejects(validateArtifacts(root), /BLEND_INVALID/)
})
