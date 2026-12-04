import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { ArrowLeft, Download, FileText, FolderOpen, Library, Plus, RefreshCw, Search, Upload } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Button } from '@/components/ui'
import { archiveCategories, archiveMatches, MAX_ARCHIVE_FILE, type ArchiveCategory, type ArchiveRecord } from './knowledge-archive-model'
import { archiveBlob, listArchive, saveArchiveFile, setArchiveCategory } from './knowledge-archive-store'
import './knowledge-archive.css'

interface DirectoryHandle {
  kind: 'directory'
  name: string
  values(): AsyncIterable<DirectoryHandle | { kind: 'file'; name: string; getFile(): Promise<File> }>
}
interface DirectoryPicker { showDirectoryPicker?: () => Promise<DirectoryHandle> }
const statusLabel = (record: ArchiveRecord) => ({ indexed: '正文已索引', unsupported: '文件名已索引 · 原件已保存', 'too-large': '正文超过 2 MB · 原件已保存', unreadable: '文本编码暂不支持 · 原件已保存' })[record.textStatus]

export function KnowledgeArchive({ report, onScenes }: { report: (message: string) => void; onScenes: () => void }) {
  const [records, setRecords] = useState<ArchiveRecord[]>([])
  const [category, setCategory] = useState<ArchiveCategory | ''>('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [watching, setWatching] = useState('')
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const alive = useRef(true)
  const scanDirectory = useRef<DirectoryHandle | undefined>(undefined)
  const signatures = useRef(new Map<string, string>())
  const refresh = useCallback(async () => {
    try { const next = await listArchive(); if (alive.current) { setRecords(next); setError(''); setLoadFailed(false) } }
    catch (reason) { if (alive.current) { setLoadFailed(true); setError(reason instanceof Error ? reason.message : '读取档案失败') } }
    finally { if (alive.current) setLoading(false) }
  }, [])
  useEffect(() => { alive.current = true; void refresh(); return () => { alive.current = false; scanDirectory.current = undefined } }, [refresh])

  const importFiles = useCallback(async (files: Iterable<File>) => {
    if (lock.current || loadFailed) return
    lock.current = true; setBusy(true); setError('')
    let saved = 0, failures = 0, oversized = 0
    try {
      for (const file of files) {
        if (!alive.current) break
        if (file.size > MAX_ARCHIVE_FILE) { oversized++; continue }
        setProgress(`正在索引第 ${saved + failures + 1} 份资料…`)
        try { await saveArchiveFile(file, file.webkitRelativePath || file.name); saved++ } catch { failures++ }
      }
      await refresh()
      if (alive.current) {
        setProgress(`已处理 ${saved} 份资料，相同内容自动合并${failures ? `；${failures} 份保存失败，可重试导入` : ''}${oversized ? `；${oversized} 份超过 16 MB，未导入` : ''}`)
        if (saved) void navigator.storage?.persist?.().catch(() => undefined)
      }
    } finally { lock.current = false; if (alive.current) setBusy(false) }
  }, [refresh, loadFailed])

  const scan = useCallback(async (directory: DirectoryHandle) => {
    if (lock.current || loadFailed) return
    lock.current = true; setBusy(true)
    let count = 0, visited = 0, failures = 0, scanError = ''
    const pending = new Map<string, string>()
    async function walk(handle: DirectoryHandle, path: string, depth: number): Promise<void> {
      if (depth > 20) throw new Error('目录层级超过 20 层，请选择更具体的文件夹')
      for await (const entry of handle.values()) {
        if (!alive.current || scanDirectory.current !== directory) return
        if (++visited > 10000) throw new Error('目录超过 10000 个条目，请选择下级文件夹；已归档资料保留')
        const relative = `${path}/${entry.name}`
        if (entry.kind === 'directory') await walk(entry, relative, depth + 1)
        else {
          const file = await entry.getFile(), signature = `${file.size}:${file.lastModified}`
          if (signatures.current.get(relative) === signature) continue
          if (file.size > MAX_ARCHIVE_FILE) { failures++; continue }
          setProgress(`正在同步文件夹，已归档 ${count} 份…`)
          try { await saveArchiveFile(file, relative); pending.set(relative, signature); count++ } catch { failures++ }
        }
      }
    }
    try {
      await walk(directory, directory.name, 0)
      pending.forEach((value, key) => signatures.current.set(key, value))
      if (alive.current) setProgress(`文件夹已检查${count ? `，归档 ${count} 份新资料` : '，没有新资料'}${failures ? `；${failures} 份超限或保存失败，可重新同步` : ''}`)
    } catch (reason) { if (alive.current) { scanDirectory.current = undefined; setWatching(''); scanError = reason instanceof Error ? reason.message : '文件夹访问中断，请重新选择' } }
    finally { await refresh(); lock.current = false; if (alive.current) { setBusy(false); if (scanError) setError(scanError) } }
  }, [refresh, loadFailed])
  useEffect(() => { const timer = window.setInterval(() => { if (scanDirectory.current && document.visibilityState === 'visible') void scan(scanDirectory.current) }, 15000); return () => clearInterval(timer) }, [scan])
  const chooseFolder = async () => {
    if (lock.current || loadFailed) return
    const picker = window as unknown as DirectoryPicker
    if (!picker.showDirectoryPicker) { folderInput.current?.click(); return }
    try {
      const handle = await picker.showDirectoryPicker()
      if (!alive.current) return
      signatures.current.clear(); scanDirectory.current = handle; setWatching(handle.name); void scan(handle)
    } catch (reason) { if ((reason as { name?: string }).name !== 'AbortError') setError('未能读取文件夹，可使用“导入文件”或拖入文件') }
  }
  const download = async (record: ArchiveRecord) => {
    try {
      const blob = await archiveBlob(record.id), url = URL.createObjectURL(blob), anchor = document.createElement('a')
      anchor.href = url; anchor.download = record.name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch { report('原件读取失败，请保留档案后检查存储空间和权限') }
  }
  const changeCategory = async (record: ArchiveRecord, value: ArchiveCategory | 'auto') => {
    if (lock.current || loadFailed) return
    lock.current = true; setBusy(true)
    try { await setArchiveCategory(record.id, value); await refresh() }
    catch { setError('分类保存失败，请重试；原件保持不变') }
    finally { lock.current = false; setBusy(false) }
  }
  const drop = (event: DragEvent) => {
    event.preventDefault(); setDragging(false)
    const items = Array.from(event.dataTransfer.items)
    if (items.some(item => item.webkitGetAsEntry?.()?.isDirectory)) { setError('拖放文件夹请使用“接入文件夹”，以完整索引下级文件'); return }
    void importFiles(Array.from(event.dataTransfer.files))
  }
  const active = records.find(record => record.id === selected)
  const visible = records.filter(record => (!category || record.category === category) && archiveMatches(record, query))
  const populated = archiveCategories.filter(item => records.some(record => record.category === item.id)).length
  const title = archiveCategories.find(item => item.id === category)?.title || '全部资料'
  const hasQuery = Boolean(query.trim())
  const showTopics = !category && !hasQuery && !active
  return <div className={`page knowledge-page archive-page ${dragging ? 'archive-dropping' : ''} ${active ? 'archive-reading' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true) }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false) }} onDrop={drop}>
    <input ref={input} type="file" multiple hidden aria-label="选择归档文件" onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; void importFiles(files) }} />
    <input ref={folderInput} type="file" multiple hidden aria-label="选择归档文件夹" {...{ webkitdirectory: '', directory: '' }} onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; void importFiles(files) }} />
    <header className="archive-header"><div><Button disabled={busy || loading || Boolean(error)} onClick={() => input.current?.click()}><Plus size={14} />导入文件</Button><Button disabled={busy || loading || Boolean(error)} onClick={() => { void chooseFolder() }}><FolderOpen size={14} />接入文件夹</Button><Button onClick={onScenes}>场景资料</Button></div></header>
    <div className="archive-summary"><span><strong>{records.length}</strong> 份已归档资料</span><span><strong>{populated}</strong> 个主题库</span><span><strong>{records.filter(record => record.textStatus === 'indexed').length}</strong> 份正文可检索</span><p>导入即索引 · 按主题归类 · 保留原件</p></div>
    <div className="archive-workspace">
      <aside className="archive-categories"><button className={!category ? 'selected' : ''} onClick={() => { setCategory(''); setSelected('') }}><Library size={15} /><span>全部资料</span><small>{records.length}</small></button>{archiveCategories.map(item => <button key={item.id} className={category === item.id ? 'selected' : ''} onClick={() => { setCategory(item.id); setSelected('') }}><i style={{ background: item.color }} /><span>{item.title}</span><small>{records.filter(record => record.category === item.id).length}</small></button>)}<div className="archive-source"><Upload size={18} /><strong>把资料放进来</strong><p>法律、论文、企业和设计资料，会自动归到对应主题。暂时无法判断的留在待整理。</p><p>单文件最多 16 MB；文本正文最多索引 2 MB。</p></div></aside>
      <section className="archive-main"><div className="archive-toolbar"><h2>{title}</h2><label><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索标题、文件路径或正文" aria-label="搜索归档资料" /></label><button className="icon-button" disabled={busy} aria-label="刷新知识档案" onClick={() => { if (scanDirectory.current) void scan(scanDirectory.current); else { setLoading(true); void refresh() } }}><RefreshCw size={15} /></button></div>
        {(error || progress || watching) && <div className={`archive-message ${error ? 'error' : ''}`} role="status">{error ? <><span>{error}</span><button onClick={() => { setError(''); setLoading(true); void refresh() }}>重试读取</button></> : <><span>{busy ? progress || '正在归档…' : progress}</span>{watching && <small>已接入 {watching} · 本页打开时每 15 秒检查新文件 <button onClick={() => { scanDirectory.current = undefined; setWatching('') }}>停止同步</button></small>}</>}</div>}
        <div className="archive-scroll">{showTopics && <div className="archive-topic-grid">{archiveCategories.filter(item => item.id !== 'inbox').map(item => <button key={item.id} style={{ '--topic-color': item.color } as CSSProperties} onClick={() => setCategory(item.id)}><small>资料主题</small><strong>{item.title}</strong><span>{item.description}</span><em>{records.filter(record => record.category === item.id).length} 份资料</em></button>)}</div>}
          {loading ? <p className="archive-empty">正在读取知识档案…</p> : loadFailed ? null : !visible.length ? showTopics ? null : <div className="archive-empty"><FileText size={28} /><strong>{hasQuery ? '没有找到匹配资料' : category ? '该分类暂无资料' : '暂无归档资料'}</strong><p>{hasQuery ? `可在${title}中搜索文件名、路径和已索引正文。` : category ? `归档至“${title}”的资料会显示在这里。` : '拖入文件，或选择一个存放资料的文件夹，自动索引并按主题归档。'}</p>{!hasQuery && <Button disabled={busy || Boolean(error)} onClick={() => input.current?.click()}><Upload size={14} />导入资料</Button>}</div> : <div className="archive-file-list">{visible.map(record => <button key={record.id} className={selected === record.id ? 'selected' : ''} onClick={() => setSelected(record.id)}><FileText size={19} /><span><strong>{record.name}</strong><small>{archiveCategories.find(item => item.id === record.category)?.title} · {statusLabel(record)}</small><small title={record.relativePath}>{record.relativePath}</small></span><em>{Math.max(1, Math.ceil(record.size / 1024))} KB</em></button>)}</div>}
        </div><footer className="archive-storage-note">原件与归档目录保存在本机。浏览器预览与桌面版分别保存；更换浏览器或清除站点数据会影响预览档案，请保留外部原件。</footer>
      </section>
      {active && <section className="archive-preview"><header><button className="icon-button" aria-label="关闭资料预览" onClick={() => setSelected('')}><ArrowLeft size={15} /></button><strong>资料阅读</strong><Button onClick={() => { void download(active) }}><Download size={13} />导出原件</Button></header><div className="archive-preview-body"><h2>{active.name}</h2><p className="archive-path">{active.relativePath}</p><div className="archive-preview-meta"><span>{statusLabel(active)}</span><label>归档至<select aria-label="调整资料分类" value={active.manualCategory ? active.category : 'auto'} disabled={busy} onChange={event => { void changeCategory(active, event.target.value as ArchiveCategory | 'auto') }}><option value="auto">自动 · {archiveCategories.find(item => item.id === active.automaticCategory)?.title}</option>{archiveCategories.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label></div>{active.textStatus === 'indexed' ? active.text ? /\.(md|markdown)$/i.test(active.name) ? <article className="markdown-preview"><ReactMarkdown remarkPlugins={[remarkGfm]}>{active.text}</ReactMarkdown></article> : <pre>{active.text}</pre> : <p className="archive-empty">这是一个空文本文件，原件已保存。</p> : <div className="archive-empty"><FileText size={28} /><strong>原件已保存</strong><p>此格式暂不支持正文解析，可导出后用对应程序阅读。文件名和来源路径仍可搜索。</p><Button onClick={() => { void download(active) }}>导出原件阅读</Button></div>}</div></section>}
    </div>{dragging && <div className="archive-drop-hint"><Upload size={32} /><strong>松开，归档这些资料</strong></div>}
  </div>
}
