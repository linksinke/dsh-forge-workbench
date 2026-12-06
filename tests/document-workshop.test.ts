import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyDrawing } from '../integrations/creative-mcp/drawing.mjs'
import { appendDocumentVersion, assertDocumentStateBudget, DOCUMENT_HISTORY_BYTES, DOCUMENT_STATE_BYTES, DOCUMENT_VERSION_LIMIT, documentOutline, prepareDocumentVersion, restoredDocumentDraft, validDocumentWorkshop, verifyDocumentVersion, workshopOf, type WorkshopDocument } from '../src/features/documents/document-workshop-model.ts'
import { importedDocument, isTextFile } from '../src/features/documents/document-library-model.ts'
import { hydrate, initialData } from '../src/model/index.ts'
import { TEST_PATHS, windowsPath } from './fixtures/paths.ts'

const time = '2026-12-06T12:00:00.000Z'
function document(): WorkshopDocument { return { id: 'document-test', title: '隔离方案', body: '# 目标\n\n旧内容', sceneId: 'scene-test', updatedAt: time } }
async function versioned() {
  const doc = document()
  const snapshot = await prepareDocumentVersion(doc, 'version-one', time)
  return appendDocumentVersion(doc, snapshot, undefined)
}

test('旧文档按需获得图文工坊默认值，不改旧正文与源文件冲突凭据', () => {
  const doc = { ...document(), exportedRevision: 'disk-revision' }
  assert.equal(doc.body, '# 目标\n\n旧内容')
  assert.equal(workshopOf(doc).drawing.mode, 'canvas')
  assert.deepEqual(workshopOf(doc).versions, [])
  assert.equal(doc.exportedRevision, 'disk-revision')
  assert.equal('workshop' in doc, false)
  assert.equal(validDocumentWorkshop(workshopOf(doc)), true)
  assert.equal(isTextFile('架构.mmd'), true)
})

test('版本快照不可随草稿图文修改而变化，保存期间的新编辑保留', async () => {
  const original = document()
  original.workshop = { ...workshopOf(original), rationale: '读者优先', drawing: emptyDrawing('mermaid') }
  const snapshot = await prepareDocumentVersion(original, 'version-one', time)
  const edited = { ...original, body: '哈希完成前继续编辑', workshop: { ...original.workshop, rationale: '新的判断' } }
  const result = appendDocumentVersion(edited, snapshot, undefined)
  snapshot.body = '外部修改快照对象'
  snapshot.drawing.source = '外部修改图稿'
  assert.equal(result.body, '哈希完成前继续编辑')
  assert.equal(result.workshop!.rationale, '新的判断')
  assert.equal(result.workshop!.versions[0].body, original.body)
  assert.equal(result.workshop!.versions[0].rationale, '读者优先')
  assert.notEqual(result.workshop!.versions[0].drawing.source, snapshot.drawing.source)
  await verifyDocumentVersion(result.workshop!.versions[0])
})

test('并行保存使用预期版本头阻止分叉覆盖，相同内容不重复创建版本', async () => {
  const doc = await versioned()
  const repeated = await prepareDocumentVersion(doc, 'repeat', time)
  assert.equal(appendDocumentVersion(doc, repeated, 'version-one'), doc)
  const next = await prepareDocumentVersion({ ...doc, body: '不同正文' }, 'version-two', time)
  assert.throws(() => appendDocumentVersion(doc, next, undefined), /版本已变化/)
  assert.equal(doc.workshop!.versions.length, 1)
  const appended = appendDocumentVersion(doc, next, 'version-one')
  assert.equal(appended.workshop!.versions.length, 2)
  assert.equal(appended.workshop!.versions[1].parentVersion, 1)
})

test('历史恢复保留冲突凭据和历史，恢复后的首个版本记录来源，后续继续顺序演进', async () => {
  const doc = { ...await versioned(), body: '当前草稿', exportedRevision: 'do-not-lose-disk-revision' }
  const priorHistory = JSON.stringify(doc.workshop!.versions)
  const draft = await restoredDocumentDraft(doc, 1)
  assert.equal(draft.body, '# 目标\n\n旧内容')
  assert.equal(draft.exportedRevision, 'do-not-lose-disk-revision')
  assert.equal(JSON.stringify(draft.workshop!.versions), priorHistory)
  assert.equal(doc.body, '当前草稿')
  const restoredSnapshot = await prepareDocumentVersion(draft, 'version-two', time)
  assert.equal(restoredSnapshot.parentVersion, 1)
  const saved = appendDocumentVersion(draft, restoredSnapshot, 'version-one')
  assert.equal(saved.workshop!.restoredFrom, undefined)
  const subsequent = await prepareDocumentVersion({ ...saved, body: '后续' }, 'version-three', time)
  assert.equal(subsequent.parentVersion, 2)
})

test('摘要损坏的历史禁止恢复，非法 SVG 和过大的版本拒绝固化而不删草稿', async () => {
  const doc = await versioned()
  doc.workshop!.versions[0].body = '损坏'
  await assert.rejects(restoredDocumentDraft(doc, 1), /摘要不一致/)
  const unsafe = document()
  unsafe.workshop = { ...workshopOf(unsafe), drawing: { ...emptyDrawing('svg'), source: '<svg><script>alert(1)</script></svg>' } }
  await assert.rejects(prepareDocumentVersion(unsafe, 'unsafe', time))
  assert.match(unsafe.workshop.drawing.source, /script/)
  await assert.rejects(prepareDocumentVersion({ ...document(), body: 'a'.repeat(2 * 1024 * 1024 + 1) }, 'huge', time), /大小上限/)
})

test('历史容量和应用状态容量达到上限时拒绝新增，不做历史淘汰', async () => {
  const doc = await versioned()
  const first = doc.workshop!.versions[0]
  const full = { ...doc, workshop: { ...doc.workshop!, versions: Array.from({ length: DOCUMENT_VERSION_LIMIT }, (_, index) => ({ ...first, id: 'version-' + index, version: index + 1, parentVersion: index || null })) } }
  const snapshot = await prepareDocumentVersion({ ...full, body: 'next' }, 'overflow', time)
  assert.throws(() => appendDocumentVersion(full, snapshot, full.workshop.versions.at(-1)?.id), /保留上限/)
  assert.equal(full.workshop.versions.length, DOCUMENT_VERSION_LIMIT)
  const oversized = await prepareDocumentVersion({ ...doc, body: '中'.repeat(Math.floor(DOCUMENT_HISTORY_BYTES / 3)) }, 'oversized', time)
  assert.throws(() => appendDocumentVersion(doc, oversized, 'version-one'), /保留上限/)
  assert.equal(doc.workshop!.versions.length, 1)
  assert.throws(() => assertDocumentStateBudget({ body: 'a'.repeat(DOCUMENT_STATE_BYTES) }), /接近容量上限/)
  assert.doesNotThrow(() => assertDocumentStateBudget({ body: 'short' }))
})

test('文档大纲跳过 fenced code 中的标题；章节行号对应原正文', () => {
  const outline = documentOutline('# 真标题\n```md\n# 不是章节\n```\n## 第二节 ##\n~~~text\n### 也不是\n~~~\n### 第三节')
  assert.deepEqual(outline, [{ level: 1, title: '真标题', line: 1 }, { level: 2, title: '第二节', line: 5 }, { level: 3, title: '第三节', line: 9 }])
})

test('文件刷新保留图文版本与理念，源文件冲突规则不变；hydrate 接受旧文档与合法工坊', async () => {
  const root = TEST_PATHS.documentsRoot
  const state = initialData(root)
  const path = windowsPath(root, '方案.md')
  const doc = { ...await versioned(), exportedPath: path, exportedRevision: 'before-read' }
  state.documents = [doc]
  const file = { path, name: '方案.md', size: 10, directory: false, modifiedAt: 1000 }
  const refreshed = importedDocument(state, file, { content: '文件新内容', revision: 'after-read' }, root, 'unused', doc)
  assert.equal(refreshed.documents[0].body, '文件新内容')
  assert.deepEqual((refreshed.documents[0] as WorkshopDocument).workshop, doc.workshop)
  assert.equal(hydrate(refreshed, root).documents[0].body, '文件新内容')
  const invalid = structuredClone(refreshed)
  ;(invalid.documents[0] as WorkshopDocument).workshop!.versions[0].version = 99
  assert.equal(validDocumentWorkshop((invalid.documents[0] as WorkshopDocument).workshop), false)
  for (const mutation of [
    (value: any) => { value.versions[0].id = '' },
    (value: any) => { value.schemaVersion = 2 },
    (value: any) => { value.drawing.objects = [{ id: 'broken' }] },
    (value: any) => { value.restoredFrom = 100 },
  ]) { const copy = structuredClone(doc.workshop!); mutation(copy); assert.equal(validDocumentWorkshop(copy), false) }
})
