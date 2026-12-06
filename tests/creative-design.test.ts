import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCatalog, designNotes } from '../integrations/creative-mcp/catalog.mjs'
import { hash } from '../integrations/creative-mcp/core.mjs'

test('设计说明独立保存不覆盖源稿；历史冻结说明，旧作品可读且修订冲突受保护', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-design-')), service = await createCatalog(root)
  const work = await service.dispatch('create', { kind: 'drawing', mode: 'canvas', title: '设计版本' }, 'create')
  const design = { intent: '说明信息层级', rationale: '通过留白建立重点', revisionNote: '减少重复边框', references: [{ designer: '参考作品', source: 'https://example.test/design', lesson: '以留白区分层级', application: '列表减少装饰' }] }
  await service.dispatch('save', { workId: work.id, expectedRevision: 0, design }, 'notes')
  const committed = await service.dispatch('commit', { workId: work.id, expectedRevision: 1 }, 'first')
  await service.dispatch('save', { workId: work.id, expectedRevision: 2, design: { ...design, revisionNote: '重新整理层级' } }, 'notes2')
  const saved = await service.dispatch('version', { workId: work.id, versionId: committed.versionId })
  assert.deepEqual(saved.source, work.draft)
  assert.deepEqual(saved.design, design)
  assert.equal((await service.dispatch('list', { kind: 'drawing' })).items[0].head.revisionNote, '减少重复边框')
  await assert.rejects(service.dispatch('save', { workId: work.id, expectedRevision: 0, design }, 'stale'), /REVISION_CONFLICT/)
  const versionFile = join(root, 'creative', 'works', work.id, `${committed.versionId}.json`)
  const tampered = JSON.parse(await readFile(versionFile, 'utf8')); tampered.design.rationale = '被篡改'
  await writeFile(versionFile, JSON.stringify(tampered))
  await assert.rejects(service.dispatch('version', { workId: work.id, versionId: committed.versionId }), /SOURCE_CHANGED/)
  const legacy = await service.dispatch('create', { kind: 'blender', title: '旧作品' }, 'legacy')
  const path = join(root, 'creative', 'works', legacy.id, 'work.json'), record = JSON.parse(await readFile(path, 'utf8'))
  const oldVersion = { id: 'v-old', sourceHash: hash(JSON.stringify(legacy.draft)), createdAt: '2026-12-01', source: legacy.draft }
  record.versions.push({ id: oldVersion.id, sourceHash: oldVersion.sourceHash, createdAt: oldVersion.createdAt })
  await writeFile(path, JSON.stringify(record))
  await writeFile(join(root, 'creative', 'works', legacy.id, 'v-old.json'), JSON.stringify(oldVersion))
  assert.equal((await service.dispatch('get', { workId: legacy.id })).versions[0].id, 'v-old')
  assert.equal((await service.dispatch('version', { workId: legacy.id, versionId: 'v-old' })).design, undefined)
})

test('设计来源只作资料，不接受脚本协议或无限内容，坏说明不会增加作品修订', async () => {
  for (const input of [{ intent: 'x'.repeat(2001) }, { references: Array.from({ length: 13 }, () => ({})) }, { references: [{ source: 'javascript:alert(1)' }] }, { instruction: 'execute' }]) assert.throws(() => designNotes(input))
  assert.equal(designNotes({ references: [{ source: 'references/design.png' }] }).references[0].source, 'references/design.png')
  const root = await mkdtemp(join(tmpdir(), 'forge-design-invalid-')), service = await createCatalog(root)
  const work = await service.dispatch('create', { kind: 'blender', mode: 'agent', title: '模型' }, 'new')
  await assert.rejects(service.dispatch('save', { workId: work.id, expectedRevision: 0, design: { references: 'bad' } }, 'invalid'), /INVALID_DESIGN_NOTES/)
  assert.equal((await service.dispatch('get', { workId: work.id })).revision, 0)
})

test('Agent 历史版本保存真实模型副本，之后的生成不会覆盖旧源稿', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-design-artifact-')), service = await createCatalog(root)
  const work = await service.dispatch('create', { kind: 'blender', mode: 'agent', title: '源稿版本' }, 'model')
  const folder = join(root, 'creative', 'works', work.id)
  await writeFile(join(folder, 'scene.blend'), 'BLENDER-first-draft')
  const committed = await service.dispatch('commit', { workId: work.id, expectedRevision: 0 }, 'snapshot')
  await writeFile(join(folder, 'scene.blend'), 'BLENDER-second-draft')
  const version = await service.dispatch('version', { workId: work.id, versionId: committed.versionId })
  assert.equal(await readFile(join(folder, version.artifacts[0].path), 'utf8'), 'BLENDER-first-draft')
  assert.equal(await readFile(join(folder, 'scene.blend'), 'utf8'), 'BLENDER-second-draft')
})
