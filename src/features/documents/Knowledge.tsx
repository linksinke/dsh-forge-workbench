import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowLeft, BookOpen, ChevronDown, ChevronRight, File, FileText, Folder, FolderOpen, Library, MoreHorizontal, Plus, Search } from 'lucide-react'
import { Button, dateLabel } from '@/components/ui'
import { call, native } from '@/lib/native'
import { uid, type AppData, type Document, type Learning, type Page, type Scene } from '@/model'
import { useDocumentLibrary } from './DocumentLibrary'
import { filePathKey, importedDocument, isMarkdownFile, isTextFile, type FileEntry, type ReadFile } from './document-library-model'
import './knowledge.css'
import { KnowledgeArchive } from './KnowledgeArchive'

interface Props {
  data: AppData
  update: (fn: (state: AppData) => AppData) => void
  report: (message: string) => void
  go: (page: Page, entityId?: string) => void
}
interface KnowledgeSpace {
  scene: Scene
  root: string
  documents: Document[]
  learning: Learning[]
}
interface KnowledgeEntry extends FileEntry { documentId?: string; learningId?: string }
interface LoadedDirectory {
  entries: KnowledgeEntry[]
  directoryNext: number | null
  fileNext: number | null
  directoryTotal: number
  fileTotal: number
  loading: boolean
  error?: string
}

const clean = (value: string) => value.toLowerCase().trim()
const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
const samePath = (left?: string, right?: string) => Boolean(left && right && filePathKey(left) === filePathKey(right))
const mergeEntries = (previous: KnowledgeEntry[], next: KnowledgeEntry[]) => {
  const values = new Map(previous.map(entry => [filePathKey(entry.path), entry]))
  next.forEach(entry => values.set(filePathKey(entry.path), entry))
  return [...values.values()].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN'))
}
const spaceSearchText = (space: KnowledgeSpace) => [space.scene.title, space.scene.description, space.root, ...space.documents.flatMap(item => [item.title, item.body]), ...space.learning.flatMap(item => [item.title, item.summary, ...item.notes.map(note => note.body)])].join(' ').toLowerCase()

function virtualDirectories(space: KnowledgeSpace): Record<string, LoadedDirectory> {
  const documentsPath = `${space.root}\\文档产物`
  const learningPath = `${space.root}\\学习资料`
  const file = (name: string, path: string, extra: Partial<KnowledgeEntry>): KnowledgeEntry => ({ name, path, directory: false, size: 0, modifiedAt: 0, ...extra })
  return {
    [filePathKey(space.root)]: { entries: [{ name: '文档产物', path: documentsPath, directory: true, size: 0, modifiedAt: 0 }, { name: '学习资料', path: learningPath, directory: true, size: 0, modifiedAt: 0 }], directoryNext: null, fileNext: null, directoryTotal: 2, fileTotal: 0, loading: false },
    [filePathKey(documentsPath)]: { entries: space.documents.map(item => file(item.title, item.exportedPath || `document:${item.id}`, { documentId: item.id, size: item.body.length, modifiedAt: Date.parse(item.updatedAt) || 0 })), directoryNext: null, fileNext: null, directoryTotal: 0, fileTotal: space.documents.length, loading: false },
    [filePathKey(learningPath)]: { entries: space.learning.map(item => file(item.title, item.exportedPath || `learning:${item.id}`, { learningId: item.id, size: item.summary.length, modifiedAt: Date.parse(item.createdAt) || 0 })), directoryNext: null, fileNext: null, directoryTotal: 0, fileTotal: space.learning.length, loading: false },
  }
}

function KnowledgeTree({ space, query, selected, onSelect }: { space: KnowledgeSpace; query: string; selected?: KnowledgeEntry; onSelect: (entry: KnowledgeEntry) => void }) {
  const library = useDocumentLibrary()
  const api = library?.api
  const sequence = useRef(0)
  const [expanded, setExpanded] = useState(() => new Set<string>())
  const [nodes, setNodes] = useState<Record<string, LoadedDirectory>>({})
  const read = useCallback(async (path: string, token: number) => {
    if (!api?.available) return
    const key = filePathKey(path)
    setNodes(current => ({ ...current, [key]: { ...(current[key] || { entries: [], directoryNext: null, fileNext: null, directoryTotal: 0, fileTotal: 0 }), loading: true, error: undefined } }))
    try {
      const [directories, files] = await Promise.all([api.browse(path, 'directories', 0), api.browse(path, 'files', 0)])
      if (token !== sequence.current) return
      setNodes(current => ({ ...current, [key]: { entries: mergeEntries(directories.entries, files.entries), directoryNext: directories.nextOffset, fileNext: files.nextOffset, directoryTotal: directories.total, fileTotal: files.total, loading: false } }))
    } catch (reason) {
      if (token === sequence.current) setNodes(current => ({ ...current, [key]: { ...(current[key] || { entries: [], directoryNext: null, fileNext: null, directoryTotal: 0, fileTotal: 0 }), loading: false, error: String(reason) } }))
    }
  }, [api])
  useEffect(() => {
    const token = ++sequence.current
    setExpanded(new Set([filePathKey(space.root)]))
    if (api?.available) { setNodes({}); void read(space.root, token) }
    else setNodes(virtualDirectories(space))
  }, [space, api?.available, read])
  const toggle = (entry: KnowledgeEntry) => {
    const key = filePathKey(entry.path)
    setExpanded(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
    if (!nodes[key] && api?.available) void read(entry.path, sequence.current)
  }
  const loadMore = async (path: string) => {
    if (!api?.available) return
    const key = filePathKey(path), current = nodes[key]
    if (!current || current.loading) return
    setNodes(value => ({ ...value, [key]: { ...current, loading: true } }))
    try {
      const [directories, files] = await Promise.all([
        current.directoryNext == null ? undefined : api.browse(path, 'directories', current.directoryNext),
        current.fileNext == null ? undefined : api.browse(path, 'files', current.fileNext),
      ])
      setNodes(value => ({ ...value, [key]: { ...current, entries: mergeEntries(current.entries, [...(directories?.entries || []), ...(files?.entries || [])]), directoryNext: directories?.nextOffset ?? null, fileNext: files?.nextOffset ?? null, loading: false } }))
    } catch (reason) { setNodes(value => ({ ...value, [key]: { ...current, loading: false, error: String(reason) } })) }
  }
  const filter = clean(query)
  const render = (path: string, depth: number): React.ReactNode => {
    const node = nodes[filePathKey(path)]
    if (!node) return null
    const visible = filter ? node.entries.filter(entry => entry.name.toLowerCase().includes(filter)) : node.entries
    return <>
      {visible.map(entry => {
        const key = filePathKey(entry.path), open = expanded.has(key)
        return <div key={key}>
          <button className={`knowledge-tree-row ${selected && samePath(selected.path, entry.path) ? 'selected' : ''}`} style={{ '--tree-depth': depth } as CSSProperties} title={entry.path} onClick={() => { if (entry.directory) toggle(entry); onSelect(entry) }}>
            <span className="knowledge-tree-chevron">{entry.directory ? open ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}</span>
            {entry.directory ? open ? <FolderOpen size={16} /> : <Folder size={16} /> : <FileText size={15} />}
            <span>{entry.name}</span>
            {entry.directory && <small>{nodes[key] ? nodes[key].directoryTotal + nodes[key].fileTotal : ''}</small>}
            {!entry.directory && <MoreHorizontal size={14} className="knowledge-tree-more" />}
          </button>
          {entry.directory && open && <div>{nodes[key]?.loading && <p className="knowledge-tree-state" style={{ '--tree-depth': depth + 1 } as CSSProperties}>读取中…</p>}{nodes[key]?.error && <p className="knowledge-tree-state error" style={{ '--tree-depth': depth + 1 } as CSSProperties}>{nodes[key].error}</p>}{render(entry.path, depth + 1)}</div>}
        </div>
      })}
      {!node.loading && !visible.length && <p className="knowledge-tree-state" style={{ '--tree-depth': depth } as CSSProperties}>{filter ? '已加载目录中没有匹配项' : '空目录'}</p>}
      {(node.directoryNext != null || node.fileNext != null) && <button className="knowledge-tree-load" style={{ '--tree-depth': depth } as CSSProperties} onClick={() => { void loadMore(path) }}>加载更多</button>}
    </>
  }
  return <div className="knowledge-tree" role="tree" aria-label={`${space.scene.title}目录`}>
    <button className={`knowledge-tree-row root ${!selected || samePath(selected.path, space.root) ? 'selected' : ''}`} style={{ '--tree-depth': 0 } as CSSProperties} onClick={() => onSelect({ name: space.scene.title, path: space.root, directory: true, size: 0, modifiedAt: 0 })}><span className="knowledge-tree-chevron"><ChevronDown size={13} /></span><Library size={16} /><span>首页</span></button>
    {nodes[filePathKey(space.root)]?.loading && <p className="knowledge-tree-state">读取中…</p>}
    {nodes[filePathKey(space.root)]?.error && <p className="knowledge-tree-state error">{nodes[filePathKey(space.root)].error}</p>}
    {render(space.root, 1)}
  </div>
}

export function KnowledgePage(props: Props) {
  const [scenes, setScenes] = useState(false)
  return scenes ? <div className="knowledge-legacy"><button className="knowledge-return" onClick={() => setScenes(false)}>← 返回资料档案</button><SceneKnowledgePage {...props} /></div> : <KnowledgeArchive report={props.report} onScenes={() => setScenes(true)} />
}

function SceneKnowledgePage({ data, update, report, go }: Props) {
  const library = useDocumentLibrary()
  const [spaceId, setSpaceId] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<KnowledgeEntry>()
  const [source, setSource] = useState<ReadFile>()
  const [reading, setReading] = useState(false)
  const request = useRef(0)
  const spaces = useMemo<KnowledgeSpace[]>(() => data.scenes.map(scene => ({ scene, root: data.documentDirectories?.[scene.id] || scene.directory, documents: data.documents.filter(item => item.sceneId === scene.id), learning: data.learning.filter(item => (item.sceneId || 'learning') === scene.id) })), [data.scenes, data.documentDirectories, data.documents, data.learning])
  const active = spaces.find(space => space.scene.id === spaceId)
  const selectedDocument = selected && data.documents.find(item => item.id === selected.documentId || samePath(item.exportedPath, selected.path))
  const selectedLearning = selected && data.learning.find(item => item.id === selected.learningId || samePath(item.exportedPath, selected.path))
  useEffect(() => { setSelected(undefined); setSource(undefined); setQuery(''); request.current++ }, [spaceId])
  useEffect(() => {
    const token = ++request.current
    setSource(undefined)
    if (!selected || selected.directory || selected.documentId || selected.learningId || !library?.api.available || !isTextFile(selected.path) || selected.size > 2 * 1024 * 1024) { setReading(false); return }
    setReading(true)
    void library.api.read(selected.path).then(value => { if (request.current === token) setSource(value) }).catch(reason => { if (request.current === token) report(`文件预览失败：${String(reason)}`) }).finally(() => { if (request.current === token) setReading(false) })
  }, [selected, library?.api, report])

  if (!active) {
    const filter = clean(query)
    const visible = spaces.filter(space => !filter || spaceSearchText(space).includes(filter))
    const totalNotes = data.learning.reduce((sum, item) => sum + item.notes.length, 0)
    return <div className="page knowledge-page knowledge-home">
      <header className="knowledge-home-header"><div><h1>知识库</h1><p>{spaces.length} 个知识库 · {data.documents.length} 份文档 · {totalNotes} 条笔记</p></div><div className="knowledge-home-actions"><Button onClick={() => go('documents')}><Plus size={14} />新建文档</Button><Button onClick={() => go('learning')}><BookOpen size={14} />学习资料</Button></div></header>
      <div className="knowledge-home-toolbar"><h2>全部知识库</h2><label><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索知识库和内容" aria-label="搜索知识库和内容" /></label></div>
      <div className="knowledge-space-grid">{visible.map(space => <button className="knowledge-space-card" key={space.scene.id} onClick={() => setSpaceId(space.scene.id)}>
        <div className="knowledge-space-cover" style={{ '--space-color': space.scene.color } as CSSProperties}><small>DSH KNOWLEDGE</small><strong>{space.scene.title}</strong><span>{space.scene.description}</span></div>
        <div className="knowledge-space-meta"><strong>{space.scene.title}</strong><span>{space.documents.length + space.learning.length} 项内容</span><small title={space.root}>{nameOf(space.root)}</small></div>
      </button>)}</div>
      {!visible.length && <div className="knowledge-home-empty"><Search size={22} /><strong>没有匹配的知识库或内容</strong><span>换一个关键词继续查找。</span></div>}
    </div>
  }

  const selectedPath = selected?.path || active.root
  const previewBody = selectedDocument?.body || selectedLearning?.summary || source?.content || ''
  const openSelected = () => {
    if (selectedDocument) go('documents', selectedDocument.id)
    else if (selectedLearning) go('learning', selectedLearning.id)
    else if (selected && native) void call('open_path', { path: selected.path }).catch(reason => report(String(reason)))
  }
  const importSelected = () => {
    if (!selected || !source || selected.directory) return
    const id = uid()
    update(state => importedDocument(state, selected, source, active.root, id))
    go('documents', id)
  }
  return <div className="page knowledge-page knowledge-browser">
    <aside className="knowledge-sidebar">
      <header><button className="icon-button" onClick={() => setSpaceId('')} aria-label="返回知识库列表" title="返回知识库列表"><ArrowLeft size={16} /></button><div className="knowledge-space-mark" style={{ '--space-color': active.scene.color } as CSSProperties}>{active.scene.title.slice(0, 1)}</div><div><strong>{active.scene.title}</strong><small title={active.root}>{nameOf(active.root)}</small></div></header>
      <label className="knowledge-tree-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索已加载目录" aria-label="搜索当前知识库目录" /></label>
      <div className="knowledge-tree-heading"><span>目录</span><small>{active.documents.length + active.learning.length} 项已收录</small></div>
      <KnowledgeTree space={active} query={query} selected={selected} onSelect={setSelected} />
      <footer><button disabled={!native} onClick={() => { void call('open_path', { path: active.root }).catch(reason => report(String(reason))) }}><FolderOpen size={14} />打开知识库目录</button></footer>
    </aside>
    <section className="knowledge-content">
      <header className="knowledge-content-header"><div><span>{active.scene.title}</span><ChevronRight size={13} /><strong>{selected ? selected.name : '首页'}</strong></div><div>{selected && !selected.directory && <Button onClick={openSelected}>{selectedDocument || selectedLearning ? '打开原内容' : '用系统打开'}</Button>}{selected && source && !selectedDocument && <Button variant="primary" onClick={importSelected}>收进文档工坊</Button>}</div></header>
      <div className="knowledge-content-body">{selected && !selected.directory ? <>
        <div className="knowledge-file-heading"><File size={26} /><div><h1>{selected.name}</h1><p title={selected.path}>{selected.path}</p></div></div>
        <div className="knowledge-file-facts"><span>{selectedDocument ? '工作台文档' : selectedLearning ? '学习资料' : '目录文件'}</span><span>{selected.size ? `${Math.ceil(selected.size / 1024)} KB` : '—'}</span><span>{selected.modifiedAt ? dateLabel(new Date(selected.modifiedAt).toISOString()) : '—'}</span></div>
        {reading && <p className="knowledge-preview-state">正在读取文件…</p>}
        {!reading && previewBody && (isMarkdownFile(selected.path) || selectedDocument ? <article className="markdown-preview knowledge-preview"><ReactMarkdown remarkPlugins={[remarkGfm]}>{previewBody}</ReactMarkdown></article> : <pre className="knowledge-text-preview">{previewBody}</pre>)}
        {!reading && !previewBody && <div className="knowledge-preview-state"><File size={28} /><strong>此文件不提供文本预览</strong><span>可以使用系统默认程序打开。</span></div>}
      </> : <>
        <div className="knowledge-overview"><div className="knowledge-overview-mark" style={{ '--space-color': active.scene.color } as CSSProperties}>{active.scene.title.slice(0, 1)}</div><div><h1>{selected?.name || active.scene.title}</h1><p>{selected?.path || active.scene.description}</p></div></div>
        {!selected && <div className="knowledge-overview-sections"><section><span>文档</span><strong>{active.documents.length}</strong></section><section><span>学习资料</span><strong>{active.learning.length}</strong></section><section><span>笔记</span><strong>{active.learning.reduce((sum, item) => sum + item.notes.length, 0)}</strong></section></div>}
        <div className="knowledge-recent"><header><h2>{selected ? '文件夹' : '最近内容'}</h2><span title={selectedPath}>{selectedPath}</span></header>{[...active.documents.slice(0, 8).map(item => ({ id: item.id, title: item.title, kind: '文档', date: item.updatedAt, page: 'documents' as Page })), ...active.learning.slice(0, 8).map(item => ({ id: item.id, title: item.title, kind: '学习', date: item.createdAt, page: 'learning' as Page }))].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10).map(item => <button key={`${item.page}:${item.id}`} onClick={() => go(item.page, item.id)}><FileText size={15} /><span><strong>{item.title}</strong><small>{item.kind} · {dateLabel(item.date)}</small></span><ChevronRight size={14} /></button>)}{!active.documents.length && !active.learning.length && <p>当前知识库还没有已收录内容，可从左侧浏览目录文件。</p>}</div>
      </>}</div>
    </section>
  </div>
}
