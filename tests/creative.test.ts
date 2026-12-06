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

test('Agent 作品保留提示词、逐版固化预览与产物', async () => {
  const { createCatalog } = await import('../integrations/creative-mcp/catalog.mjs')
  const root = await mkdtemp(join(tmpdir(), 'forge-creative-agent-'))
  const catalog = await createCatalog(root)
  const created = await catalog.dispatch('create', { kind: 'blender', mode: 'agent', title: '浮空岛' }, 'agent-001')
  assert.equal(created.mode, 'agent')
  assert.deepEqual(created.draft, { prompt: '' })
  await assert.rejects(catalog.dispatch('save', { workId: created.id, expectedRevision: 0, draft: { prompt: 42 } }, 'agent-bad'))
  await catalog.dispatch('save', { workId: created.id, expectedRevision: 0, draft: { prompt: '低多边形浮空岛' } }, 'agent-002')
  const folder = join(root, 'creative', 'works', created.id)
  await writeFile(join(folder, 'preview.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  await writeFile(join(folder, 'model.glb'), Buffer.from('glTF' + '\u0002\u0000\u0000\u0000' + 'x'.repeat(32), 'utf8'))
  const committed = await catalog.dispatch('commit', { workId: created.id, expectedRevision: 1 }, 'agent-003')
  const version = await catalog.dispatch('version', { workId: created.id, versionId: committed.versionId })
  assert.deepEqual(version.artifacts.map((file: { name: string }) => file.name), ['preview.png', 'model.glb'])
  assert.equal(version.preview.mime, 'image/png')
  assert.equal(version.source.prompt, '低多边形浮空岛')
  const listed = await catalog.dispatch('list', { kind: 'blender' })
  assert.equal(listed.items[0].mode, 'agent')
  await assert.rejects(catalog.dispatch('create', { kind: 'drawing', mode: 'agent', title: 'x' }, 'agent-004'))
})

test('原生命令同时登记在权限与 build.rs 清单里', async () => {
  const commands = ['creative_artifact', 'blender_shell_open', 'blender_shell_bounds', 'blender_shell_visible', 'blender_shell_state', 'blender_shell_close']
  const permission = await readFile(new URL('../src-tauri/permissions/workbench.toml', import.meta.url), 'utf8')
  const build = await readFile(new URL('../src-tauri/build.rs', import.meta.url), 'utf8')
  for (const name of commands) {
    assert.ok(permission.includes(`"${name}"`), `workbench.toml 缺少 ${name}`)
    assert.ok(build.includes(`"${name}"`), `build.rs 缺少 ${name}`)
  }
})

test('产物目录先落地、缺 work.json 时作品列表仍然可用', async () => {
  const { createCatalog } = await import('../integrations/creative-mcp/catalog.mjs')
  const root = await mkdtemp(join(tmpdir(), 'forge-creative-stray-'))
  const catalog = await createCatalog(root)
  const created = await catalog.dispatch('create', { kind: 'blender', mode: 'agent', title: '正常作品' }, 'stray-001')
  const stray = join(root, 'creative', 'works', 'w-stray-folder')
  await mkdir(stray, { recursive: true })
  await writeFile(join(stray, 'preview.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  const listed = await catalog.dispatch('list', { kind: 'blender' })
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].id, created.id)
})
