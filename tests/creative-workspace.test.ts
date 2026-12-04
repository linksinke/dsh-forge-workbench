import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCatalog } from '../integrations/creative-mcp/catalog.mjs'
import { emptyDrawing, renderDrawing, safeSvg } from '../integrations/creative-mcp/drawing.mjs'
import { createService, atomicJson, recipe, hash } from '../integrations/creative-mcp/core.mjs'
import { defaultNavigationOrder, normalizeNavigationOrder } from '../src/model/index.ts'

const temporary = (name: string) => mkdtemp(join(tmpdir(), `forge-${name}-`))

test('创作导航补齐两个工作台且保留旧快照的自定义顺序', () => {
  const old = ['home', 'chat', 'tasks', 'documents', 'neural']
  const next = normalizeNavigationOrder(old)
  assert.deepEqual(next.slice(0, old.length), old)
  assert.equal(next.filter(p => p === 'blender').length, 1)
  assert.equal(next.filter(p => p === 'drawing').length, 1)
  assert.deepEqual(defaultNavigationOrder.slice(defaultNavigationOrder.indexOf('documents'), defaultNavigationOrder.indexOf('documents') + 3), ['documents', 'blender', 'drawing'])
})

test('对象文字按文本转义，基础结构图可渲染且危险源稿被拒绝', () => {
  const drawing = emptyDrawing()
  drawing.objects.push({ id: 'text', type: 'text', x: 10, y: 20, width: 100, height: 50, fill: '#112233', stroke: 'none', fontSize: 20, text: '<script>alert("x")</script>&' })
  const svg = renderDrawing(drawing)
  assert.ok(svg.includes('&lt;script&gt;'))
  assert.ok(!svg.includes('<script>'))
  assert.ok(renderDrawing(emptyDrawing('mermaid')).includes('需求'))
  for (const source of ['<svg onload="alert(1)"/>', '<svg><script/></svg>', '<svg><image href="https://example.test/a"/></svg>', '<svg><foreignObject/></svg>', '<!DOCTYPE svg><svg/>', '<svg><rect fill="url(//example.test/a)"/></svg>', '<svg><g></svg>', '<svg/><svg/>']) assert.throws(() => safeSvg(source), source)
  assert.throws(() => renderDrawing({ ...emptyDrawing('mermaid'), source: 'flowchart LR\nclick A "https://example.test"' }))
  assert.throws(() => renderDrawing({ ...drawing, objects: [...drawing.objects, ...drawing.objects] }))
})

test('作品保存可重载，旧修订不能覆盖，同请求返回原回执且历史版本不变', async () => {
  const root = await temporary('catalog'), service = await createCatalog(root)
  const work = await service.dispatch('create', { kind: 'drawing', mode: 'canvas', title: '合成画稿' }, 'create')
  const draft = { ...work.draft, background: '#112233' }
  const input = { workId: work.id, expectedRevision: 0, draft }
  const saved = await service.dispatch('save', input, 'save')
  assert.deepEqual(await service.dispatch('save', input, 'save'), saved)
  await assert.rejects(service.dispatch('save', { ...input, draft: { ...draft, background: '#ffffff' } }, 'save'), /REQUEST_CONFLICT/)
  await assert.rejects(service.dispatch('save', input, 'stale'), /REVISION_CONFLICT/)
  const version = await service.dispatch('commit', { workId: work.id, expectedRevision: 1 }, 'version')
  const again = await createCatalog(root)
  assert.equal((await again.dispatch('get', { workId: work.id })).revision, 2)
  assert.equal((await again.dispatch('version', { workId: work.id, versionId: version.versionId })).source.background, '#112233')
  await again.dispatch('save', { ...input, expectedRevision: 2, draft: { ...draft, background: '#abcdef' } }, 'later')
  const exported = await again.dispatch('export', { workId: work.id, expectedRevision: 3, versionId: version.versionId, format: 'svg' }, 'export')
  const bytes = await readFile(join(exported.output, exported.file))
  assert.ok(bytes.toString().includes('#112233'))
  assert.equal(hash(bytes), exported.sha256)
  const sourcePath = join(root, 'creative', 'works', work.id, `${version.versionId}.json`)
  const tampered = JSON.parse(await readFile(sourcePath, 'utf8')); tampered.source.background = '#ffffff'
  await writeFile(sourcePath, JSON.stringify(tampered))
  await assert.rejects(again.dispatch('version', { workId: work.id, versionId: version.versionId }), /SOURCE_CHANGED/)
})

test('损坏源稿不能发布版本，忙锁和目录联接点不产生越界写入', async () => {
  const root = await temporary('catalog-safe'), service = await createCatalog(root)
  const work = await service.dispatch('create', { kind: 'drawing', mode: 'svg', title: '源稿' }, 'new')
  await service.dispatch('save', { workId: work.id, expectedRevision: 0, draft: { ...work.draft, source: '<svg><script/></svg>' } }, 'draft')
  await assert.rejects(service.dispatch('commit', { workId: work.id, expectedRevision: 1 }, 'bad'))
  assert.equal((await service.dispatch('get', { workId: work.id })).versions.length, 0)
  await mkdir(join(root, 'creative', 'works', work.id, '.write-lock'))
  await assert.rejects(service.dispatch('save', { workId: work.id, expectedRevision: 1, draft: work.draft }, 'busy'), /WORK_BUSY/)
  const linked = await temporary('linked'), outside = await temporary('outside')
  await symlink(outside, join(linked, 'creative'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects((await createCatalog(linked)).dispatch('create', { kind: 'blender', title: '越界' }, 'no'), /UNSAFE_DIRECTORY/)
  await assert.rejects(service.dispatch('get', { workId: '../escape' }), /INVALID_ID/)
  await assert.rejects(service.dispatch('create', { kind: 'blender', title: '过长标识' }, 'a'.repeat(80)), /INVALID_ID/)
})

test('建模意图先保存配方，跨工作区查询和取消被拒绝，旧接口仍可查看历史', async () => {
  const root = await temporary('job-scope'), a = await temporary('scope-a'), b = await temporary('scope-b')
  const service = await createService(root), spec = recipe({})
  for (const [id, workspace] of [['a', a], ['b', b]]) await atomicJson(join(service.jobs, `${id}.json`), { version: 1, id, token: 'synthetic', requestHash: 'synthetic', workspace, output: join(workspace, `creative-output/${id}`), recipe: spec, state: 'completed' })
  assert.deepEqual((await service.dispatch('list', {}, a)).jobs.map((j: { id: string }) => j.id), ['a'])
  assert.equal((await service.dispatch('list')).jobs.length, 2)
  for (const action of ['job', 'cancel', 'preview']) await assert.rejects(service.dispatch(action, { job: 'b' }, a), /SCOPE_DENIED/)
  const catalog = await createCatalog(a), work = await catalog.dispatch('create', { kind: 'blender', title: '建模' }, 'new')
  await catalog.dispatch('link', { workId: work.id, expectedRevision: 0, jobId: 'prepared', recipe: spec }, 'link')
  assert.deepEqual((await (await createCatalog(a)).dispatch('get', { workId: work.id })).jobs[0].recipe, spec)
})
