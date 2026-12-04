// Synthetic, isolated browser fixture. No real user archive or workspace is read.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { KnowledgeArchive } from '../src/features/documents/KnowledgeArchive'
import { archiveBlob, listArchive, saveArchiveFile, setArchiveCategory } from '../src/features/documents/knowledge-archive-store'
import '../src/features/documents/knowledge.css'

const databaseName = `dsh-knowledge-synthetic-${sessionStorage.getItem('archive-fixture-id') || crypto.randomUUID()}`
sessionStorage.setItem('archive-fixture-id', databaseName.replace('dsh-knowledge-synthetic-', ''))
const realOpen = indexedDB.open.bind(indexedDB)
indexedDB.open = (_name, version) => realOpen(databaseName, version)
const checks: string[] = []
const check = (name: string, condition: boolean) => { if (!condition) throw new Error(name); checks.push(`通过：${name}`) }
const law = new File(['# 法规参考\n\n合成检索词：银杏资料\n\n这是虚构测试资料。'], '法规.md')
try {
  const before = await listArchive()
  const first = await saveArchiveFile(law)
  check('文本按主题归档', first.automaticCategory === 'law' && first.textStatus === 'indexed')
  await setArchiveCategory(first.id, 'enterprise')
  await saveArchiveFile(law)
  let items = await listArchive()
  check('重复不增加且人工分类保留', items.filter(item => item.id === first.id).length === 1 && items.find(item => item.id === first.id)?.category === 'enterprise')
  check('原件字节可回读', await (await archiveBlob(first.id)).text() === await law.text())
  await setArchiveCategory(first.id, 'auto')
  await saveArchiveFile(new File(['%PDF synthetic content'], '研究论文.pdf'))
  await saveArchiveFile(new File(['一些无法识别的合成资料'], '未命名.txt'))
  items = await listArchive()
  check('正文与原件索引状态分开', items.some(item => item.name === '研究论文.pdf' && item.textStatus === 'unsupported'))
  check('无法归类进入待整理', items.some(item => item.name === '未命名.txt' && item.category === 'inbox'))
  check('重开同一隔离库保留记录', before.length === 0 || before.some(item => item.id === first.id))
  let blockWrite = false
  const originalTransaction = IDBDatabase.prototype.transaction
  IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
    if (blockWrite && args[1] === 'readwrite') throw new Error('synthetic write failure')
    return originalTransaction.apply(this, args)
  }
  blockWrite = true
  let rejected = false
  try { await saveArchiveFile(new File(['拒绝写入'], '失败.txt')) } catch { rejected = true }
  blockWrite = false
  check('写入失败返回失败且原件仍可读', rejected && await (await archiveBlob(first.id)).text() === await law.text())
  document.getElementById('checks')!.textContent = checks.join('\n')
} catch (error) { document.getElementById('checks')!.textContent = `失败：${String(error)}\n${checks.join('\n')}` }
// Controlled directory source used only in this synthetic fixture.
let generation = 0
Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => ({ kind: 'directory', name: '合成同步目录', async *values() { yield { kind: 'file', name: '设计素材.md', getFile: async () => new File([`设计资料第${generation++}版`], '设计素材.md', { lastModified: generation }) } } }) })
document.body.style.cssText = 'margin:0;--base:#f6f7f9;--panel:#fff;--raised:#eef1f4;--line:#dde2e7;--muted:#657385;--text:#273344;--accent:#397687;--accent-soft:#e3f0f4;--err:#c44;color:var(--text);font-family:system-ui'
document.getElementById('root')!.style.height = '850px'
createRoot(document.getElementById('root')!).render(<KnowledgeArchive report={message => { document.getElementById('checks')!.textContent += `\n提示：${message}` }} onScenes={() => { document.getElementById('checks')!.textContent += '\n场景资料入口正常' }} />)
