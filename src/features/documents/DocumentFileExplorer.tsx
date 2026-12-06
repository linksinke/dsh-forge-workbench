import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUp, Copy, Folder, FolderOpen, HardDrive, RefreshCw } from 'lucide-react'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'
import { call } from '@/lib/native'
import { useDocumentLibrary } from './DocumentLibrary'
import { appendFileEntries, reloadDirectoryEntries, type DirectoryListing } from './document-library-model'
import './document-explorer.css'

/** 右侧目录导航；选择目录后左侧由同一Provider自动读取文件列表。 */
export function DocumentFileExplorer() {
  const library = useDocumentLibrary()
  const [browseDirectory, setBrowseDirectory] = useState<string | null>(library?.directory || null)
  const [address, setAddress] = useState(library?.directory || '')
  const [listing, setListing] = useState<DirectoryListing>()
  const currentListing = useRef(listing)
  currentListing.current = listing
  const folderScroll = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const sequence = useRef(0)
  const moreLock = useRef(false)
  const api = library?.api
  useEffect(() => { if (library?.directory) { setBrowseDirectory(library.directory); setAddress(library.directory) } }, [library?.directory])
  useViewportRefresh(() => setRevision(value => value + 1))
  useEffect(() => {
    const request = ++sequence.current
    moreLock.current = false
    const previous = currentListing.current?.directory === browseDirectory ? currentListing.current : undefined
    if (!previous) { setListing(undefined); if (folderScroll.current) folderScroll.current.scrollTop = 0 }
    setError('')
    if (!api?.available) { setLoading(false); return }
    setLoading(true)
    void reloadDirectoryEntries(api.browse, browseDirectory, 'directories', previous?.entries.length || 1, () => sequence.current === request).then(value => {
      if (request !== sequence.current) return
      setListing(value)
      setAddress(value.directory || '')
    }).catch(reason => { if (request === sequence.current) setError(String(reason)) })
      .finally(() => { if (request === sequence.current) setLoading(false) })
    return () => { if (sequence.current === request) sequence.current++ }
  }, [api, browseDirectory, revision])
  if (!library) return null
  const more = async () => {
    if (!api || loading || moreLock.current || listing?.nextOffset == null) return
    moreLock.current = true
    setLoading(true)
    const request = sequence.current
    try {
      const next = await api.browse(browseDirectory, 'directories', listing.nextOffset)
      if (request === sequence.current) setListing(current => current ? { ...next, entries: appendFileEntries(current.entries, next.entries) } : next)
    } catch (reason) { if (request === sequence.current) setError(String(reason)) }
    finally { if (request === sequence.current) { moreLock.current = false; setLoading(false) } }
  }
  const select = (directory: string) => { void library.select(directory).then(selected => { if (selected) { setBrowseDirectory(selected); setAddress(selected); setRevision(value => value + 1) } }) }
  const currentDirectory = listing?.directory || browseDirectory || ''
  const copyCurrent = () => { if (!currentDirectory) return; if (!navigator.clipboard?.writeText) { setError('当前环境不支持剪贴板，请手动复制路径'); return } void navigator.clipboard.writeText(currentDirectory).then(() => setError('')).catch(reason => setError(`复制路径失败：${String(reason)}`)) }
  const openCurrent = () => { if (!currentDirectory) return; void call('open_path', { path: currentDirectory }).catch(reason => setError(String(reason))) }
  return <aside className="inspector document-file-explorer" id="scene-inspector" aria-label="文件资源管理器">
    <header className="document-explorer-header"><span><FolderOpen size={15} />文件资源</span><div className="document-explorer-actions"><button className="icon-button" aria-label="复制当前目录路径" title="复制当前目录路径" disabled={!currentDirectory} onClick={copyCurrent}><Copy size={14} /></button><button className="icon-button" aria-label="在资源管理器中打开当前目录" title="在资源管理器中打开当前目录" disabled={!currentDirectory || !api?.available} onClick={openCurrent}><FolderOpen size={14} /></button><button className="icon-button" aria-label="选择目录" title="选择磁盘或输入目录地址" disabled={!api?.available || library.selecting} onClick={() => { setBrowseDirectory(null); setAddress('') }}><HardDrive size={15} /></button></div></header>
    <div className="document-explorer-navigation">
      <button className="button" title="返回上层目录" aria-label="返回上层目录" disabled={!api?.available || loading || library.selecting || !listing?.directory} onClick={() => { if (listing?.parent) select(listing.parent); else { setBrowseDirectory(null); setAddress('') } }}><ArrowUp size={14} />上层</button>
      <button className="button" title="获取当前目录及文件列表" aria-label="刷新目录和文件" disabled={!api?.available || loading || library.selecting} onClick={() => { setRevision(value => value + 1); library.refresh() }}><RefreshCw size={14} className={loading || library.selecting ? 'spin' : ''} />刷新</button>
    </div>
    <form className="document-explorer-address" onSubmit={event => { event.preventDefault(); if (address.trim()) select(address.trim()) }}><input aria-label="目录地址" value={address} onChange={event => setAddress(event.target.value)} placeholder="输入完整目录地址" disabled={!api?.available || library.selecting} /><button type="submit" className="icon-button" aria-label="读取目录" title="读取并同步此目录" disabled={!api?.available || !address.trim() || library.selecting}><ArrowRight size={14} /></button></form>
    <div className="document-explorer-location" title={listing?.directory || browseDirectory || '磁盘位置'}>{listing?.directory || (browseDirectory ? (api?.available ? '目录读取中' : browseDirectory) : '磁盘位置')}</div>
    <div className="document-explorer-folders" ref={folderScroll} onScroll={event => { const node = event.currentTarget; if (node.scrollHeight - node.scrollTop - node.clientHeight < 60) void more() }}>
      {!api?.available && <p className="document-explorer-hint">在桌面程序中可浏览本机目录，并同步到左侧文件列表。</p>}
      {error && <p className="document-explorer-error" role="alert">{error}</p>}
      {listing?.entries.map(entry => <button key={entry.path} className="document-explorer-folder" title={entry.path} disabled={library.selecting} onClick={() => select(entry.path)}><Folder size={16} /><span>{entry.name}</span><ArrowRight size={12} /></button>)}
      {loading && <p className="document-explorer-hint" role="status">正在获取目录…</p>}
      {!loading && listing && !listing.entries.length && <p className="document-explorer-hint">当前目录没有下级文件夹。{library.folderMode && library.directory === listing.directory ? '文件已同步到左侧。' : '可同步此目录文件到左侧。'}</p>}
      {listing?.nextOffset != null && <button className="document-explorer-more" disabled={loading} onClick={() => { void more() }}>加载更多目录（{listing.entries.length}/{listing.total}）</button>}
    </div>
    <footer className="document-explorer-footer">
      {listing?.directory && <button className="button" disabled={!api?.available || library.selecting} onClick={() => select(listing.directory!)}><FolderOpen size={14} />{library.selecting ? '同步中…' : '同步此目录文件'}</button>}
      <p>{library.folderMode ? `左侧：${library.listing?.total ?? '—'} 个文件` : '点击目录即可同步文件到左侧'}</p>
      {Boolean(listing?.skipped) && <p>已跳过 {listing!.skipped} 个链接或无法读取的条目</p>}
    </footer>
  </aside>
}
