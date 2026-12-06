import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowDownToLine, Code2, Columns2, Eye, FileText, Folder, RefreshCw, Search, Trash2 } from 'lucide-react'
import { AddButton, Button, Empty, dateLabel } from '@/components/ui'
import { fileName, now, uid, type AppData } from '@/model'
import { nativeDocumentFiles, useDocumentLibrary } from './DocumentLibrary'
import { documentRevision, filePathKey, importedDocument, isMarkdownFile, isTextFile, type FileEntry } from './document-library-model'
import { DocumentCode, DocumentGraphics, DocumentProcessing, DocumentRationale, DocumentVersions } from './DocumentWorkshop'
import { assertDocumentStateBudget, type WorkshopDocument } from './document-workshop-model'
import './documents.css'

interface Props { data: AppData; update: (fn: (s: AppData) => AppData) => void; report: (s: string) => void }
export function DocumentsPage({ data, update, report, workspaceDir, initialSelected = '' }: Props & { workspaceDir: string; initialSelected?: string }) {
  const library = useDocumentLibrary()
  const api = library?.api || nativeDocumentFiles
  const [selected, setSelected] = useState(initialSelected || data.documents[0]?.id || '')
  const [mode, setMode] = useState<'edit' | 'split' | 'preview'>('split')
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState('')
  const [filter, setFilter] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [tab, setTab] = useState<'text' | 'graphics' | 'versions'>('text')
  const editor = useRef<HTMLTextAreaElement>(null)
  const reading = useRef(0)
  const saving = useRef(false)
  const listScroll = useRef<HTMLDivElement>(null)
  const currentData = useRef(data)
  currentData.current = data
  const doc: WorkshopDocument | undefined = data.documents.find(value => value.id === selected) || data.documents[0]
  const folderMode = Boolean(library?.folderMode)
  const files = library?.listing?.entries || []
  useEffect(() => { if (initialSelected) { setSelected(initialSelected); setFilter(''); library?.showWorkbench() } }, [initialSelected, library?.showWorkbench])
  useEffect(() => { reading.current++; setOpening(''); setFilter(''); if (listScroll.current) listScroll.current.scrollTop = 0 }, [library?.directory, folderMode])
  useEffect(() => { setConfirmDelete(false) }, [doc?.id])
  useEffect(() => () => { reading.current++ }, [])
  const edit = (value: Partial<WorkshopDocument>) => update(state => ({ ...state, documents: state.documents.map(item => item.id === doc?.id ? { ...item, ...value, updatedAt: now() } : item) }))
  const commitDocument = async (change: (value: WorkshopDocument) => WorkshopDocument) => {
    const id = doc?.id
    const apply = (state: AppData) => {
      if (!state.documents.some(item => item.id === id)) throw new Error('文档已移除，版本操作已取消')
      const next = { ...state, documents: state.documents.map(item => item.id === id ? change(item) : item) }
      assertDocumentStateBudget(next)
      return next
    }
    if (library) await library.persist(apply)
    else update(apply)
  }
  const exportWorkshopFile = async (content: string, extension: 'svg' | 'json', suffix: string) => {
    if (!doc || !api.available) throw new Error('请在桌面程序中导出文件')
    const root = folderMode && library ? library.directory : workspaceDir.replace(/[\\/]+$/, '') + '/文档产物'
    const path = root.replace(/[\\/]+$/, '') + '/' + fileName(doc.title) + '-' + suffix + '-' + uid().slice(0, 8) + '.' + extension
    if (library) await library.persist(state => state)
    await api.write(path, content)
    library?.refresh()
    report('已导出 ' + path)
  }
  const focusLine = (line: number) => {
    setMode('split')
    requestAnimationFrame(() => {
      const textarea = editor.current
      if (!textarea || !doc) return
      const offset = doc.body.split('\n').slice(0, line - 1).reduce((total, value) => total + value.length + 1, 0)
      textarea.focus(); textarea.setSelectionRange(offset, offset)
      textarea.scrollTop = (line - 1) * (parseFloat(getComputedStyle(textarea).lineHeight) || 22)
    })
  }
  const create = () => {
    const id = uid()
    const root = folderMode ? library?.directory : undefined
    const path = root ? root.replace(/[\\/]+$/, '') + '/未命名文档-' + id.slice(0, 8) + '.md' : undefined
    update(state => ({ ...state, documents: [{ id, title: '未命名文档', body: '', sceneId: state.sceneId, updatedAt: now(), exportedPath: path, sourceRoot: root }, ...state.documents] }))
    library?.showWorkbench()
    setFilter('')
    setSelected(id)
  }
  const openFile = async (file: FileEntry) => {
    if (!isTextFile(file.path) || file.size > 2 * 1024 * 1024 || !library) return
    const request = ++reading.current
    const sceneId = data.sceneId
    setOpening(file.path)
    const previous = currentData.current.documents.find(item => item.exportedPath && filePathKey(item.exportedPath) === filePathKey(file.path))
    try {
      if (previous && (!previous.exportedRevision || await documentRevision(previous.body) !== previous.exportedRevision)) {
        if (reading.current === request && currentData.current.sceneId === sceneId) { setSelected(previous.id); report('已恢复此文件的工作台编辑，尚未保存回文件的内容已保留') }
        return
      }
      const source = await api.read(file.path)
      if (reading.current !== request || currentData.current.sceneId !== sceneId) return
      const current = currentData.current.documents.find(item => item.exportedPath && filePathKey(item.exportedPath) === filePathKey(file.path))
      const id = current?.id || uid()
      if (current && (!previous || current.body !== previous.body || current.exportedRevision !== previous.exportedRevision || current.title !== previous.title)) {
        setSelected(current.id)
        report('读取期间出现了新的编辑，已保留工作台内容')
        return
      }
      update(state => importedDocument(state, file, source, library.directory, id, previous))
      setSelected(id)
    } catch (reason) { if (reading.current === request) report('文件打开失败：' + String(reason)) }
    finally { if (reading.current === request) setOpening('') }
  }
  const exportDocument = async () => {
    if (!doc || saving.current) return
    saving.current = true
    setBusy(true)
    const root = folderMode && library ? library.directory : workspaceDir.replace(/[\\/]+$/, '') + '/文档产物'
    const path = doc.exportedPath || root.replace(/[\\/]+$/, '') + '/' + fileName(doc.title) + '-' + doc.id.slice(0, 8) + '.md'
    try {
      if (library) await library.persist(state => state)
      const result = await api.write(path, doc.body, doc.exportedRevision)
      update(state => ({ ...state, documents: state.documents.map(item => item.id === doc.id ? { ...item, exportedPath: path, exportedRevision: result.revision, sourceRoot: doc.sourceRoot || (folderMode ? library?.directory : undefined) } : item) }))
      library?.refresh()
      report('已保存 ' + path)
    } catch (reason) { report('保存失败，编辑内容已保留：' + String(reason)) }
    finally { saving.current = false; setBusy(false) }
  }
  const visibleDocuments = data.documents.filter(item => item.title.toLowerCase().includes(filter.toLowerCase()))
  const visibleFiles = files.filter(item => item.name.toLowerCase().includes(filter.toLowerCase()))
  return <div className="page document-page" role="region" aria-label="文档工作区">
    <div className="split-view">
      <aside className="list-panel document-list-panel" aria-label="文档列表">
        <div className="document-list-toolbar">
          <AddButton onClick={create}>新建文档</AddButton>
          {library && <div className="document-list-source"><button aria-pressed={!folderMode} onClick={library.showWorkbench}>工作台文档</button><button aria-pressed={folderMode} disabled={!api.available} onClick={library.showFolder}>目录文件</button></div>}
          {folderMode && <p className="document-list-path" title={library?.directory}>{library?.directory}</p>}
          <div className="mini-search"><Search size={15} /><input placeholder={folderMode ? '查找已加载文件' : '查找文档'} aria-label="查找文档或文件" value={filter} onChange={event => setFilter(event.target.value)} /></div>
          {folderMode && <div className="document-list-file-count"><span>{files.length} / {library?.listing?.total ?? '—'} 个文件</span><button className="icon-button" title="刷新文件列表" aria-label="刷新文件列表" disabled={library?.loading || library?.selecting} onClick={library?.refresh}><RefreshCw size={12} /></button></div>}
        </div>
        <div className="document-list-scroll" ref={listScroll} onScroll={event => { const node = event.currentTarget; if (folderMode && !filter && node.scrollHeight - node.scrollTop - node.clientHeight < 80) void library?.loadMore() }}>
          {folderMode ? <>
            {library?.error && <p className="document-file-error" role="alert">{library.error}</p>}
            {visibleFiles.map(file => {
              const supported = isTextFile(file.path) && file.size <= 2 * 1024 * 1024
              const active = doc?.exportedPath && filePathKey(doc.exportedPath) === filePathKey(file.path)
              return <button className={'list-item ' + (active ? 'selected' : '')} key={file.path} disabled={!supported || library?.selecting} title={file.path + (!supported ? ' · 此文件请使用对应程序查看（文本编辑上限2 MiB）' : '')} onClick={() => { void openFile(file) }}>
                <span className="file-symbol sand"><FileText size={17} /></span><div><strong>{file.name}</strong><small>{opening === file.path ? '正在读取…' : supported ? (file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB') : '此类型或大小不支持编辑'}</small></div>
              </button>
            })}
            {library?.loading && <p className="list-empty" role="status">正在读取文件列表…</p>}
            {!library?.loading && !visibleFiles.length && <p className="list-empty">{filter ? '已加载的文件中没有匹配项' : '此目录没有文件'}</p>}
            {library?.listing?.nextOffset != null && <button className="document-file-more" disabled={library.loading} onClick={() => { void library.loadMore() }}>加载更多文件（{files.length}/{library.listing.total}）</button>}
            {Boolean(library?.listing?.skipped) && <p className="list-empty">已跳过链接或无法读取的条目</p>}
          </> : <>
            {visibleDocuments.map(item => <button className={'list-item ' + (doc?.id === item.id ? 'selected' : '')} key={item.id} onClick={() => setSelected(item.id)}><span className="file-symbol sand"><FileText size={17} /></span><div><strong>{item.title}</strong><small>{dateLabel(item.updatedAt)}</small></div></button>)}
            {!visibleDocuments.length && <p className="list-empty">{filter ? '没有匹配的文档' : '第一份作品，从空白开始。'}</p>}
          </>}
        </div>
      </aside>
      <section className="content-panel editor-panel" aria-label="文档编辑区">
        {doc ? <>
          <div className="editor-top"><input className="document-title" aria-label="文档标题" value={doc.title} onChange={event => edit({ title: event.target.value })} /><div className="row"><div className="segmented">{([{ id: 'edit', icon: <Code2 size={15} />, title: '编辑' }, { id: 'split', icon: <Columns2 size={15} />, title: '分栏' }, { id: 'preview', icon: <Eye size={15} />, title: '预览' }] as const).map(item => <button key={item.id} title={item.title} className={mode === item.id ? 'active' : ''} onClick={() => setMode(item.id)}>{item.icon}</button>)}</div><Button onClick={() => { void exportDocument() }} disabled={busy || !api.available}><ArrowDownToLine size={15} />{busy ? '保存中' : doc.exportedPath ? '保存文件' : '导出 .md'}</Button></div></div>
          {doc.exportedPath && <p className="document-file-path" title={doc.exportedPath}>{doc.exportedPath}</p>}
          <div className="document-workshop-tabs" role="group" aria-label="文档工坊功能">{([{ id: 'text', title: '文档编辑' }, { id: 'graphics', title: '图形绘制' }, { id: 'versions', title: '版本演进' }] as const).map(item => <button key={item.id} aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>{item.title}</button>)}<span>草稿持续保存 · 正文与图稿共同迭代</span></div>
          <DocumentRationale document={doc} edit={edit} />
          {tab === 'text' ? <><DocumentProcessing document={doc} edit={edit} focusLine={focusLine} /><div className={'editor-workspace ' + mode}>{mode !== 'preview' && <textarea ref={editor} className="markdown-editor" aria-label="文档正文" spellCheck={false} placeholder={'# 开始写作\n\n用 Markdown 组织你的想法…'} value={doc.body} onChange={event => edit({ body: event.target.value })} />}{mode !== 'edit' && (isMarkdownFile(doc.exportedPath) ? <article className="markdown-preview"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ code: DocumentCode }}>{doc.body || '*这里会显示文档预览*'}</ReactMarkdown></article> : <pre className="document-plain-preview">{doc.body || '文件内容为空'}</pre>)}</div></> : tab === 'graphics' ? <DocumentGraphics key={doc.id} document={doc} edit={edit} exportGraphic={svg => exportWorkshopFile(svg, 'svg', '图稿')} /> : <DocumentVersions key={doc.id} document={doc} current={() => currentData.current.documents.find(item => item.id === doc.id)} commit={commitDocument} report={report} exportArchive={archive => exportWorkshopFile(archive, 'json', '版本档案')} />}
          <footer className="editor-footer"><span>{doc.body.length} 字符 · {isMarkdownFile(doc.exportedPath) ? 'Markdown' : '文本'}</span>{confirmDelete ? <span className="row"><span>从工作台移除？</span><Button variant="danger" onClick={() => { update(state => ({ ...state, documents: state.documents.filter(item => item.id !== doc.id) })); setConfirmDelete(false) }}>确认移除</Button><Button onClick={() => setConfirmDelete(false)}>保留</Button></span> : <button className="icon-button" title={doc.exportedPath ? '从工作台移除此文档，不删除源文件' : '删除文档'} onClick={() => setConfirmDelete(true)}><Trash2 size={14} /></button>}</footer>
        </> : <Empty icon={folderMode ? <Folder size={32} /> : <FileText size={32} />} title={folderMode ? '选择左侧文件开始编辑' : '开始一份新的作品'} text={folderMode ? '目录文件按需读取，可编辑文本；右侧切换目录，左侧自动更新。' : '写方案、学习笔记、工作记录或 Markdown 图稿源文件。'} action={<AddButton onClick={create}>创建文档</AddButton>} />}
      </section>
    </div>
  </div>
}

