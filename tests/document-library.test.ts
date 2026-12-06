import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { appendFileEntries, documentRevision, filePathKey, importedDocument, isMarkdownFile, isTextFile, reloadDirectoryEntries, type DirectoryListing, type FileEntry } from '../src/features/documents/document-library-model.ts'
import { hydrate, initialData } from '../src/model/index.ts'
import { TEST_FILES, TEST_PATHS, v1Path, windowsPath } from './fixtures/paths.ts'

const file: FileEntry = { name: TEST_FILES.note, path: windowsPath(TEST_PATHS.documentsRoot, TEST_FILES.note), directory: false, size: 20, modifiedAt: 100_000 }
const documentsRootForward = TEST_PATHS.documentsRoot.replaceAll('\\', '/')
const externalRootForward = TEST_PATHS.externalRoot.replaceAll('\\', '/')

test('目录分页追加不重复、不丢顺序；Windows忽略大小写而POSIX保留大小写', () => {
  const next = { ...file, name: '第二份.md', path: windowsPath(TEST_PATHS.documentsRoot, '第二份.md') }
  assert.deepEqual(appendFileEntries([file], [{ ...file, path: `${documentsRootForward.toLowerCase()}/${TEST_FILES.note}` }, next]).map(item => item.name), [TEST_FILES.note, '第二份.md'])
  assert.equal(filePathKey(windowsPath(TEST_PATHS.documentsRoot, 'A.md')), filePathKey(TEST_PATHS.documentsRoot.toLowerCase().replaceAll('\\', '/') + '/a.md'))
  assert.notEqual(filePathKey('/notes/A.md'), filePathKey('/notes/a.md'))
})

test('文件列表可以显示非文本，编辑只接受已支持的文本格式', () => {
  for (const path of ['方案.md', 'README.MARKDOWN', '字幕.srt', '配置.json', '程序.tsx']) assert.equal(isTextFile(path), true)
  for (const path of ['照片.png', '程序.exe', '档案.zip', '表格.xlsx']) assert.equal(isTextFile(path), false)
  assert.equal(isMarkdownFile('配置.json'), false)
  assert.equal(isMarkdownFile('README.MD'), true)
})

test('刷新保持已加载页数，目录切换后不继续读取旧目录的分页', async () => {
  const offsets: number[] = []
  const read = async (_directory: string | null, _kind: 'directories' | 'files', offset = 0): Promise<DirectoryListing> => {
    offsets.push(offset)
    return { directory: documentsRootForward, parent: externalRootForward, total: 3, skipped: 0, entries: [{ ...file, path: `${documentsRootForward}/${offset}.md` }], nextOffset: offset < 2 ? offset + 1 : null }
  }
  assert.equal((await reloadDirectoryEntries(read, documentsRootForward, 'files', 2)).entries.length, 2)
  assert.deepEqual(offsets, [0, 1])
  offsets.length = 0
  await reloadDirectoryEntries(read, documentsRootForward, 'files', 3, () => false)
  assert.deepEqual(offsets, [0])
})

test('分页位置异常不会无限读取', async () => {
  const read = async (): Promise<DirectoryListing> => ({ directory: documentsRootForward, parent: externalRootForward, total: 2, skipped: 0, entries: [file], nextOffset: 0 })
  await assert.rejects(reloadDirectoryEntries(read, documentsRootForward, 'files', 2), /未前进/)
})

test('文件内容版本与原生UTF-8字节哈希一致，可用于草稿判定与冲突保护', async () => {
  const body = '# 中文笔记\n\n时间点 12:30\n'
  assert.equal(await documentRevision(body), createHash('sha256').update(body, 'utf8').digest('hex'))
  assert.notEqual(await documentRevision(body), await documentRevision(body + '新编辑'))
})

test('打开目录文件只纳入被打开的文件，保留原工作台文档且重复打开不复制', () => {
  const state = initialData(TEST_PATHS.root)
  state.documents.push({ id: 'draft', title: '原有草稿', body: '保留编辑', sceneId: 'daily', updatedAt: '' })
  const opened = importedDocument(state, file, { content: '磁盘正文', revision: 'r1' }, TEST_PATHS.documentsRoot, 'opened')
  assert.equal(opened.documents.length, 2)
  assert.equal(opened.documents[0].sourceRoot, TEST_PATHS.documentsRoot)
  assert.equal(opened.documents[1].body, '保留编辑')
  const refreshed = importedDocument(opened, file, { content: '磁盘新正文', revision: 'r2' }, TEST_PATHS.documentsRoot, 'unused', opened.documents[0])
  assert.equal(refreshed.documents.length, 2)
  assert.equal(refreshed.documents[0].id, 'opened')
  assert.equal(refreshed.documents[0].body, '磁盘新正文')
})

test('磁盘读取期间新输入和重命名优先，不能覆盖当前草稿', () => {
  const opened = importedDocument(initialData(TEST_PATHS.root), file, { content: '旧正文', revision: 'r1' }, TEST_PATHS.documentsRoot, 'opened')
  const baseline = opened.documents[0]
  const changed = { ...opened, documents: [{ ...baseline, body: '读取期间的新输入' }] }
  assert.equal(importedDocument(changed, file, { content: '磁盘旧快照', revision: 'r2' }, TEST_PATHS.documentsRoot, 'unused', baseline), changed)
  const renamed = { ...opened, documents: [{ ...baseline, title: '读取期间修改的标题' }] }
  assert.equal(importedDocument(renamed, file, { content: '磁盘旧快照', revision: 'r2' }, TEST_PATHS.documentsRoot, 'unused', baseline), renamed)
})

test('旧快照兼容目录配置，便携迁移重绑定内部目录并保留外部来源', () => {
  const state = initialData(TEST_PATHS.root)
  state.documentDirectories = { daily: v1Path.program(TEST_PATHS.root, '资料'), learning: TEST_PATHS.courseRoot }
  state.documents.push({ id: 'file', title: '笔记', body: '', sceneId: 'daily', updatedAt: '', exportedPath: v1Path.program(TEST_PATHS.root, '资料', TEST_FILES.note), sourceRoot: v1Path.program(TEST_PATHS.root, '资料') })
  const moved = hydrate(state, TEST_PATHS.secondMovedRoot)
  assert.equal(moved.documentDirectories?.daily, v1Path.program(TEST_PATHS.secondMovedRoot, '资料'))
  assert.equal(moved.documentDirectories?.learning, TEST_PATHS.courseRoot)
  assert.equal(moved.documents[0].sourceRoot, v1Path.program(TEST_PATHS.secondMovedRoot, '资料'))
  assert.equal(hydrate(initialData(TEST_PATHS.root), TEST_PATHS.root).documentDirectories?.daily, undefined)
  assert.throws(() => hydrate({ ...state, documentDirectories: { daily: 42 } }, TEST_PATHS.root))
})
