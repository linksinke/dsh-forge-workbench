import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowUp, ChevronRight, Copy, FileText, Folder, FolderOpen, RefreshCw, X } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { EngineChat, EngineUiBlockedContext } from '@/features/chat/EngineChat'
import { ConversationExpandButton } from '@/components/ConversationExpandButton'
import { nativeDocumentFiles } from '@/features/documents/DocumentLibrary'
import { appendFileEntries, filePathKey, isMarkdownFile, isTextFile, type DirectoryListing, type FileEntry } from '@/features/documents/document-library-model'
import { PaneDivider } from '@/features/mission/PaneDivider'
import { paneExtent } from '@/features/mission/brain-layout'
import { usePaneSize } from '@/features/mission/useBrainLayout'
import { programDirectory } from '@/features/mission/program-workspace'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'
import { call, rpc } from '@/lib/native'
import { activeWorkbenchChat } from '@/features/chat/workbench-workspaces'
import { parentDirectory } from '@/features/files/file-paths'
import type { AppData, EngineStatus } from '@/model'
import './review-workspace.css'

interface PreviewFile { id: string; title: string; body: string; path?: string }
interface Props {
  data: AppData
  engine: EngineStatus
  sessionId: string
  onSessionChange: (id: string) => void
  report: (message: string) => void
  records: ReactNode
}

/** 文件保持在左侧多个预览区域；右侧目录和官方对话共用既有受控接口。 */
export function ReviewWorkspace({ data, engine, sessionId, onSessionChange, report, records }: Props) {
  const [view, setView] = useState<'files' | 'records'>('files')
  const [opened, setOpened] = useState<PreviewFile[]>([])
  const [nodes, setNodes] = useState<Record<string, DirectoryListing>>({})
  const [expanded, setExpanded] = useState<string[]>([])
  const [pending, setPending] = useState<string[]>([])
  const [error, setError] = useState('')
  const [reading, setReading] = useState('')
  const [sideWidth, setSideWidth] = useState<number | null>(null)
  const [treeHeight, setTreeHeight] = useState<number | null>(null)
  const [resizing, setResizing] = useState(false)
  const [resolvedDirectory, setResolvedDirectory] = useState<{ sessionId: string; directory: string }>()
  const [directoryError, setDirectoryError] = useState('')
  const workspace = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLElement>(null)
  const size = usePaneSize(workspace)
  const sideSize = usePaneSize(side)
  const width = paneExtent(sideWidth, size.width, 9, 300, 300, .36)
  const height = paneExtent(treeHeight, sideSize.height, 9, 160, 210, .43)
  const separate = activeWorkbenchChat(data, 'review', sessionId)
  const effectiveSession = separate?.status === 'verified' ? separate.sessionId : sessionId
  const binding = separate?.status === 'verified' ? separate : data.sceneSessions?.find(item => item.sessionId === effectiveSession && item.root === data.portableRoot && item.status === 'verified')
  const actualDirectory = resolvedDirectory?.sessionId === effectiveSession ? resolvedDirectory.directory : undefined
  const root = actualDirectory || binding?.canonicalDirectory || binding?.directory || programDirectory(data)
  const rootAvailable = !effectiveSession || Boolean(actualDirectory || binding)
  const [treeRoot, setTreeRoot] = useState(root)
  const generation = useRef(0)
  const readSequence = useRef(0)
  const loads = useRef(new Set<string>())
  const parentBlocked = useContext(EngineUiBlockedContext)
  useEffect(() => { setTreeRoot(root) }, [root])
  useEffect(() => {
    let active = true
    setResolvedDirectory(undefined); setDirectoryError('')
    if (!nativeDocumentFiles.available || !effectiveSession || engine.status !== 'running' || engine.connected === false) return
    void rpc<{ items: { sessionId: string; cwd?: string }[] }>('session/list', { _request: {} }).then(result => {
      if (!active) return
      const directory = result.items.find(item => item.sessionId === effectiveSession)?.cwd
      if (directory) setResolvedDirectory({ sessionId: effectiveSession, directory })
      else setDirectoryError('当前会话目录尚未返回，暂不读取其他目录。')
    }).catch(() => { if (active) setDirectoryError('会话工作区读取失败，等待重新连接后核对。') })
    return () => { active = false }
  }, [effectiveSession, engine.status, engine.connected, engine.pid])
  const documents = data.documents.filter(item => item.sceneId === data.sceneId)
  const previews = opened.map(file => {
    const document = documents.find(item => `document:${item.id}` === file.id)
    const review = data.reviews.find(item => `review:${item.id}` === file.id)
    return document ? { ...file, title: document.title, body: document.body } : review ? reviewFile(review) : file
  })

  async function loadDirectory(directory: string, more = false) {
    if (!nativeDocumentFiles.available || !rootAvailable || loads.current.has(directory)) return
    const token = generation.current
    const previous = nodes[directory]
    if (more && previous?.nextOffset == null) return
    loads.current.add(directory)
    setPending(value => [...value, directory])
    setError('')
    try {
      // Both kinds use the same paginated native contract as the document library.
      const files = await nativeDocumentFiles.browse(directory, 'files', more ? previous!.nextOffset! : 0)
      let folders = more ? undefined : await nativeDocumentFiles.browse(directory, 'directories')
      let folderOffset = 0
      while (folders?.nextOffset != null && generation.current === token) {
        if (folders.nextOffset <= folderOffset) throw new Error('目录分页未前进，请重试')
        folderOffset = folders.nextOffset
        const next = await nativeDocumentFiles.browse(directory, 'directories', folderOffset)
        folders = { ...next, entries: appendFileEntries(folders.entries, next.entries) }
      }
      if (generation.current !== token) return
      setNodes(value => ({ ...value, [directory]: { ...files, entries: appendFileEntries(more ? previous!.entries : folders?.entries || [], files.entries) } }))
    } catch (reason) { if (generation.current === token) setError(`目录读取失败：${String(reason)}`) }
    finally { if (generation.current === token) { loads.current.delete(directory); setPending(value => value.filter(item => item !== directory)) } }
  }
  function refresh() {
    generation.current++
    loads.current.clear()
    setPending([])
    setNodes({})
    void loadDirectory(treeRoot)
  }
  useEffect(() => {
    generation.current++
    readSequence.current++
    loads.current.clear()
    setNodes({}); setPending([]); setExpanded([treeRoot]); setOpened([]); setReading(''); setError('')
    void loadDirectory(treeRoot)
    return () => { generation.current++; readSequence.current++ }
  }, [treeRoot, data.sceneId, rootAvailable])
  useViewportRefresh(refresh)
  function copyPath(path: string) {
    if (!navigator.clipboard?.writeText) { report('当前环境不支持剪贴板，请手动复制路径'); return }
    void navigator.clipboard.writeText(path).then(() => report(`已复制路径：${path}`)).catch(reason => report(`复制路径失败：${String(reason)}`))
  }
  function openLocal(path: string) {
    void call('open_path', { path }).catch(reason => report(`打开本地失败：${String(reason)}`))
  }
  function pin(file: PreviewFile) {
    readSequence.current++
    setReading('')
    setView('files')
    setOpened(value => value.some(item => item.id === file.id) ? value.map(item => item.id === file.id ? file : item) : [...value, file])
  }
  async function openFile(file: FileEntry) {
    if (!isTextFile(file.path) || file.size > 2 * 1024 * 1024) { report('此文件暂不支持内嵌预览，请在文档工坊或工作目录中查看'); return }
    const draft = documents.find(item => item.exportedPath && filePathKey(item.exportedPath) === filePathKey(file.path))
    if (draft) { pin({ id: `document:${draft.id}`, title: draft.title, body: draft.body, path: draft.exportedPath }); return }
    const token = ++readSequence.current
    setReading(file.path)
    try {
      const result = await nativeDocumentFiles.read(file.path)
      if (readSequence.current === token) pin({ id: file.path, title: file.name, body: result.content, path: file.path })
    } catch (reason) { if (readSequence.current === token) report(`文件预览失败：${String(reason)}`) }
    finally { if (readSequence.current === token) setReading('') }
  }
  function renderDirectory(directory: string, depth = 0): ReactNode {
    const listing = nodes[directory]
    return <>{listing?.entries.map(file => file.directory ? <div key={file.path}>
      <button className="review-file-row" style={{ paddingLeft: 12 + depth * 14 }} aria-expanded={expanded.includes(file.path)} onClick={() => {
        const open = expanded.includes(file.path)
        setExpanded(value => open ? value.filter(item => item !== file.path) : [...value, file.path])
        if (!open && !nodes[file.path]) void loadDirectory(file.path)
      }}><ChevronRight size={12} className={expanded.includes(file.path) ? 'rotated' : ''} /><Folder size={14} /><span>{file.name}</span></button>
      {expanded.includes(file.path) && renderDirectory(file.path, depth + 1)}
    </div> : <button key={file.path} className={`review-file-row ${opened.some(item => item.id === file.path || item.path === file.path) ? 'selected' : ''}`} style={{ paddingLeft: 26 + depth * 14 }} title={file.path} onClick={() => void openFile(file)}><FileText size={14} /><span>{file.name}</span>{reading === file.path && <small>读取中</small>}</button>)}
      {pending.includes(directory) && <p className="review-tree-note">正在读取…</p>}
      {listing?.nextOffset != null && <button className="review-load-more" disabled={pending.includes(directory)} onClick={() => void loadDirectory(directory, true)}>加载更多文件</button>}
      {listing && !listing.entries.length && <p className="review-tree-note">此目录暂无文件</p>}
    </>
  }
  return <EngineUiBlockedContext.Provider value={parentBlocked || resizing}>
    <div className="review-workspace" ref={workspace} style={{ '--review-side-width': `${width.value}px`, '--review-tree-height': `${height.value}px` } as CSSProperties} aria-label="复盘与进化">
      <section className="review-preview-pane" aria-label="文件预览区域">
        <header className="review-pane-heading"><div className="review-view-tabs" role="tablist" aria-label="复盘工作区视图"><button role="tab" aria-selected={view === 'files'} onClick={() => setView('files')}>文件预览 <small>{previews.length}</small></button><button role="tab" aria-selected={view === 'records'} onClick={() => setView('records')}>复盘记录 <small>{data.reviews.length}</small></button></div></header>
        <div className="review-files-canvas" hidden={view !== 'files'}>
          {previews.length ? previews.map(file => <section className="review-file-preview" key={file.id} aria-label={`预览 ${file.title}`}><header><FileText size={14} /><strong title={file.title}>{file.title}</strong>{file.path && <button className="icon-button" title="复制文件路径" aria-label={`复制 ${file.title} 的路径`} onClick={() => copyPath(file.path!)}><Copy size={13} /></button>}{file.path && <button className="icon-button" title="打开所在目录" aria-label={`打开 ${file.title} 所在目录`} onClick={() => openLocal(parentDirectory(file.path!))}><FolderOpen size={13} /></button>}<button className="icon-button" aria-label={`关闭预览 ${file.title}`} onClick={() => setOpened(value => value.filter(item => item.id !== file.id))}><X size={13} /></button></header><div className="review-preview-body">{isMarkdownFile(file.path) ? <article className="markdown-preview"><ReactMarkdown remarkPlugins={[remarkGfm]}>{file.body || '*文件内容为空*'}</ReactMarkdown></article> : <pre>{file.body}</pre>}</div></section>) : <div className="review-preview-empty"><FileText size={30} /><strong>把文件放在这里，一起看</strong><p>从右侧目录点选文件，每份文件会在独立区域展开。</p><span>复盘、方法和下一步，可以并排对照。</span></div>}
        </div>
        <div className="review-records-pane" hidden={view !== 'records'}>{records}</div>
      </section>
      <PaneDivider label="调整文件预览与右侧面板宽度" orientation="vertical" value={width.value} min={width.min} max={width.max} direction={-1} onChange={setSideWidth} onActiveChange={setResizing} />
      <aside className="review-resource-side" ref={side}>
        <section className="review-resource-tree" aria-label="文件资源目录"><header className="review-pane-heading"><strong>文件资源</strong><div className="review-tree-actions"><button className="icon-button" aria-label="上一级目录" title="上一级目录" disabled={!nativeDocumentFiles.available || treeRoot === parentDirectory(treeRoot)} onClick={() => setTreeRoot(parentDirectory(treeRoot))}><ArrowUp size={14} /></button><button className="icon-button" aria-label="复制当前目录路径" title="复制当前目录路径" onClick={() => copyPath(treeRoot)}><Copy size={14} /></button><button className="icon-button" aria-label="在资源管理器中打开当前目录" title="在资源管理器中打开当前目录" onClick={() => openLocal(treeRoot)}><FolderOpen size={14} /></button><button className="icon-button" aria-label="刷新复盘文件目录" disabled={pending.includes(treeRoot)} onClick={refresh}><RefreshCw size={14} /></button></div></header><div className="review-tree-path" title={treeRoot}>{treeRoot}</div><div className="review-tree-scroll">
          <div className="review-tree-group"><FolderOpen size={14} /><span title={treeRoot}>工作目录</span></div>
          {directoryError && <p className="review-tree-note" role="status">{directoryError}</p>}
          {nativeDocumentFiles.available ? rootAvailable ? renderDirectory(treeRoot) : <p className="review-tree-note">等待核对当前会话的实际工作目录。</p> : <p className="review-tree-note">桌面程序中可展开实际工作目录。</p>}
          {error && <p className="review-tree-error" role="alert">{error}<button onClick={refresh}>重试</button></p>}
        </div></section>
        <PaneDivider label="调整文件目录与对话高度" orientation="horizontal" value={height.value} min={height.min} max={height.max} onChange={setTreeHeight} onActiveChange={setResizing} />
        <section className="review-conversation" aria-label="复盘对话"><header className="review-pane-heading"><div><strong>自我复盘</strong><ConversationExpandButton region={side} /></div></header><div className="review-chat-body"><EngineChat scope="review" engine={engine} sessionId={sessionId} onSessionChange={onSessionChange} /></div></section>
      </aside>
    </div>
  </EngineUiBlockedContext.Provider>
}

function reviewFile(review: AppData['reviews'][number]): PreviewFile {
  return { id: `review:${review.id}`, title: `${review.title}.md`, body: `# ${review.title}\n\n## 事实与证据\n\n${review.evidence}\n\n## 新的理解\n\n${review.learned}\n\n## 下次行动\n\n${review.next}` }
}
