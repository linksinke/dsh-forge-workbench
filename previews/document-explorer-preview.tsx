// 全部目录与文件仅为内存夹具；不读取本机文件，不保存工作台数据。
import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DocumentLibraryProvider, type DocumentFilesApi } from '../src/features/documents/DocumentLibrary'
import { DocumentFileExplorer } from '../src/features/documents/DocumentFileExplorer'
import { DocumentsPage } from '../src/features/documents/Documents'
import { documentRevision, type DirectoryListing, type FileEntry } from '../src/features/documents/document-library-model'
import { initialData, type AppData } from '../src/model/index'
import '../src/styles/global.css'
import '../src/app/layout/sidebar.css'

const initial = initialData('D:\\文件管理样例')
initial.scenes[0].directory = 'D:/示例资料'
initial.documents.push({ id: 'draft', title: '原有未保存草稿', body: '# 保留这份工作台草稿\n\n切换目录不覆盖它。', sceneId: 'daily', updatedAt: '' })
const roots = ['D:/', 'E:/']
const folder = (name: string, path: string): FileEntry => ({ name, path, directory: true, size: 0, modifiedAt: 0 })
const bodies = new Map<string, string>()
const files = Array.from({ length: 420 }, (_, index): FileEntry => {
  const name = '笔记-' + String(index + 1).padStart(3, '0') + '.md'
  const path = 'D:/示例资料/' + name
  const body = '# ' + name + '\n\n此为内存样例的文件正文。\n\n' + Array.from({ length: 100 }, (_, line) => '正文行 ' + line).join('\n')
  bodies.set(path, body)
  return { name, path, directory: false, size: body.length, modifiedAt: 100_000 }
})
files.push({ name: '图片.png', path: 'D:/示例资料/图片.png', directory: false, size: 1000, modifiedAt: 100_000 })
bodies.set('D:/示例资料/课程/字幕.txt', '这是子目录中的字幕样例。')
const api: DocumentFilesApi = {
  available: true,
  select: async path => { if (!['D:/', 'E:/', 'D:/示例资料', 'D:/示例资料/课程', 'E:/空目录'].includes(path) && !path.startsWith('D:/示例资料/文件夹-')) throw new Error('样例目录不存在'); return path },
  browse: async (directory, kind, offset = 0): Promise<DirectoryListing> => {
    let entries: FileEntry[] = []
    if (directory == null) entries = roots.map(path => folder(path, path))
    else if (kind === 'directories') entries = directory === 'D:/' ? [folder('示例资料', 'D:/示例资料')] : directory === 'E:/' ? [folder('空目录', 'E:/空目录')] : directory === 'D:/示例资料' ? [folder('课程', 'D:/示例资料/课程'), ...Array.from({ length: 80 }, (_, index) => folder('文件夹-' + String(index + 1).padStart(2, '0'), 'D:/示例资料/文件夹-' + String(index + 1).padStart(2, '0')))] : []
    else entries = directory === 'D:/示例资料' ? files : directory === 'D:/示例资料/课程' ? [{ name: '字幕.txt', path: 'D:/示例资料/课程/字幕.txt', directory: false, size: 50, modifiedAt: 100_000 }] : []
    const next = offset + 60
    return { directory, parent: directory == null || roots.includes(directory) ? null : directory.substring(0, directory.lastIndexOf('/') + (directory.lastIndexOf('/') === 2 ? 1 : 0)), entries: entries.slice(offset, next), total: entries.length, skipped: 0, nextOffset: next < entries.length ? next : null }
  },
  read: async path => { const content = bodies.get(path); if (content == null) throw new Error('样例文件不存在'); return { content, revision: await documentRevision(content) } },
  write: async (path, content, expectedRevision) => { const previous = bodies.get(path); if ((previous === undefined ? undefined : await documentRevision(previous)) !== expectedRevision) throw new Error('DOCUMENT_CONFLICT 样例文件已在外部变化'); bodies.set(path, content); return { revision: await documentRevision(content) } },
}

function Preview() {
  const [data, setData] = useState(initial)
  const current = useRef(data)
  current.current = data
  const [notice, setNotice] = useState('')
  const [inspector, setInspector] = useState(true)
  const update = (change: (value: AppData) => AppData) => { const next = change(current.current); current.current = next; setData(next) }
  return <DocumentLibraryProvider data={data} active persist={async change => update(change)} report={setNotice} api={api}>
    <div className={'desktop icon-navigation ' + (inspector ? '' : 'inspector-hidden')}>
      <header style={{ gridColumn: '1/-1', display: 'flex', alignItems: 'center', gap: 15, padding: '0 15px' }}><span>独立内存样例：421个文件、81个文件夹，不读取本机磁盘</span><button onClick={() => setInspector(value => !value)}>开合资源管理器</button><button onClick={() => { const doc = current.current.documents.find(value => value.exportedPath); if (doc?.exportedPath) { bodies.set(doc.exportedPath, '外部修改过的文件'); setNotice('已模拟外部改动') } }}>模拟外部修改</button></header>
      <main className="main-area documents-main" style={{ gridColumn: 2 }}><DocumentsPage data={data} update={update} report={setNotice} workspaceDir="D:/示例资料" /></main>
      {inspector && <DocumentFileExplorer />}
      <footer style={{ gridRow: 3, gridColumn: '1/-1', padding: '8px 14px', fontSize: 10 }} role="status">{notice || '目录选择、文件读取和保存均使用内存夹具'}</footer>
    </div>
  </DocumentLibraryProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
