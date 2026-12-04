import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { archiveMatches, classifyArchive, indexArchiveFile, MAX_ARCHIVE_FILE, mergeArchiveRecord, validateArchiveRecord } from '../src/features/documents/knowledge-archive-model.ts'

test('资料按文件名、目录和正文归类，未知与冲突主题进入待整理', () => {
  assert.equal(classifyArchive('民法典.pdf', '', ''), 'law')
  assert.equal(classifyArchive('记录.txt', '论文/材料', ''), 'research')
  assert.equal(classifyArchive('记录.txt', '', '这是企业资料'), 'enterprise')
  assert.equal(classifyArchive('参考.png', '设计', ''), 'design')
  assert.equal(classifyArchive('指南.md', '', ''), 'reference')
  assert.equal(classifyArchive('法律论文.pdf', '', ''), 'inbox')
  assert.equal(classifyArchive('abc.bin', '', ''), 'inbox')
})

test('文本归档保留字节，内容摘要支持重复合并和跨文件名识别', async () => {
  const body = '# 法律参考\n可搜索的独有句子'
  const first = await indexArchiveFile(new File([body], '法规.md', { lastModified: 42 }))
  const second = await indexArchiveFile(new File([body], '副本.md'))
  assert.equal(first.record.id, createHash('sha256').update(body).digest('hex'))
  assert.equal(first.record.id, second.record.id)
  assert.equal(new TextDecoder().decode(first.bytes), body)
  assert.equal(first.record.textStatus, 'indexed')
  assert.equal(archiveMatches(first.record, '独有句子 法律'), true)
  assert.equal(archiveMatches(first.record, '不存在'), false)
  assert.equal(validateArchiveRecord(first.record), true)
})

test('重复导入不重置人工归档和首次导入时间，自动归档可更新', async () => {
  const { record } = await indexArchiveFile(new File(['同一原件'], 'abc.txt'))
  const manual = { ...record, category: 'design' as const, manualCategory: true }
  const next = { ...record, importedAt: '2027-01-01T00:00:00Z', automaticCategory: 'law' as const, category: 'law' as const }
  assert.equal(mergeArchiveRecord(manual, next).category, 'design')
  assert.equal(mergeArchiveRecord(manual, next).importedAt, record.importedAt)
  assert.equal(mergeArchiveRecord(record, next).category, 'law')
})

test('非文本原件保留；异常UTF8不编造正文；超大文件拒绝', async () => {
  const original = new Uint8Array([0, 255, 12, 70])
  const pdf = await indexArchiveFile(new File([original], '论文.pdf'))
  assert.equal(pdf.record.textStatus, 'unsupported')
  assert.deepEqual(pdf.bytes, original)
  assert.equal(pdf.record.category, 'research')
  assert.equal((await indexArchiveFile(new File([original], '说明.txt'))).record.textStatus, 'unreadable')
  const long = await indexArchiveFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], '长文.txt'))
  assert.equal(long.record.textStatus, 'too-large')
  assert.equal(long.bytes.length, 2 * 1024 * 1024 + 1)
  await assert.rejects(indexArchiveFile(new File([new Uint8Array(MAX_ARCHIVE_FILE + 1)], '大文件.pdf')), /16 MB/)
})

test('损坏和未知版本字段不会被当作合法目录继续覆盖', async () => {
  const { record } = await indexArchiveFile(new File(['内容'], '记录.txt'))
  for (const patch of [{ id: '../escape' }, { size: -1 }, { category: 'missing' }, { automaticCategory: null }, { importedAt: 'bad' }, { textStatus: 'ready' }, { text: null }, { manualCategory: 'yes' }]) assert.equal(validateArchiveRecord({ ...record, ...patch }), false)
  assert.equal(validateArchiveRecord(null), false)
})
