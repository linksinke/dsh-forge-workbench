import { useEffect, useState } from 'react'
import { Copy, FileText, FolderOpen, RefreshCw } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Button, Modal } from '@/components/ui'
import { call, native } from '@/lib/native'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'

interface WorkspaceFile { path: string; relativePath: string; size: number; modifiedAt: number }
interface Listing { files: WorkspaceFile[]; truncated: boolean }
export interface ImportedFile { title: string; body: string; path: string; revision: string }

export function WorkspaceFiles({ directory, revision, report, onImport, onPreviewChange }: { directory: string; revision: string; report: (text: string) => void; onImport: (file: ImportedFile) => void; onPreviewChange?: (open: boolean) => void }) {
  const [listing, setListing] = useState<Listing>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [opened, setOpened] = useState<ImportedFile>()
  useViewportRefresh(() => {
    setRefresh(value => value + 1)
    if (opened) void call<{ content: string; revision: string }>('read_document', { path: opened.path })
      .then(result => setOpened(current => current?.path === opened.path ? { ...current, body: result.content, revision: result.revision } : current))
      .catch(reason => report(String(reason)))
  })
  useEffect(() => { setOpened(undefined) }, [directory])
  useEffect(() => { onPreviewChange?.(Boolean(opened)); return () => onPreviewChange?.(false) }, [opened, onPreviewChange])
  useEffect(() => {
    if (!native) return
    let cancelled = false
    setLoading(true)
    setListing(undefined)
    setError('')
    void call<Listing>('workspace_files', { directory }).then(result => {
      if (!cancelled) setListing(result)
    }).catch(reason => { if (!cancelled) setError(String(reason)) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [directory, revision, refresh])
  const read = async (file: WorkspaceFile) => {
    if (file.size > 2 * 1024 * 1024) { report('此文件超过预览的 2 MiB 限制，请在工作目录中查看'); return }
    if (!/\.(md|markdown|txt|srt|vtt|json|csv|ya?ml|html|css|tsx?|jsx?|py|rs|toml|log)$/i.test(file.path)) { report('此文件格式请在工作目录中查看'); return }
    try {
      const result = await call<{ content: string; revision: string }>('read_document', { path: file.path })
      setOpened({ title: file.relativePath, body: result.content, path: file.path, revision: result.revision })
    } catch (reason) { report(String(reason)) }
  }
  const copyDirectory = () => { if (!directory) return; if (!navigator.clipboard?.writeText) { report('当前环境不支持剪贴板，请手动复制路径'); return } void navigator.clipboard.writeText(directory).then(() => report(`已复制路径：${directory}`)).catch(reason => report(`复制路径失败：${String(reason)}`)) }
  const openDirectory = () => { if (directory) void call('open_path', { path: directory }).catch(reason => report(String(reason))) }
  return <section className="workspace-files"><header><span><FileText size={12} />工作目录文件</span><div className="workspace-file-actions"><button title="复制当前目录路径" aria-label="复制当前目录路径" onClick={copyDirectory}><Copy size={12} /></button><button title="在资源管理器中打开当前目录" aria-label="在资源管理器中打开当前目录" onClick={openDirectory}><FolderOpen size={12} /></button><button title="刷新工作目录文件" disabled={loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={12} className={loading ? 'spin' : ''} /></button></div></header>
    {error && <p className="mission-error">{error}</p>}
    {listing?.files.length ? <div className="workspace-file-list">{listing.files.slice(0, 30).map(file => <button key={file.path} title={file.path} onClick={() => { void read(file) }}><FileText size={12} /><span>{file.relativePath}</span><small>{file.size < 1024 ? `${file.size} B` : `${Math.ceil(file.size / 1024)} KB`}</small></button>)}</div> : <p className="workspace-file-empty">{loading ? '正在检查目录' : '当前目录还没有可列出的文件'}</p>}
    {(listing?.truncated || (listing?.files.length || 0) > 30) && <p className="workspace-file-empty">已显示部分文件，可打开目录查看全部内容。</p>}
    {opened && <Modal title={opened.title} onClose={() => setOpened(undefined)}><div className="artifact-preview">{/\.(md|markdown)$/i.test(opened.path) ? <article className="markdown-preview"><ReactMarkdown remarkPlugins={[remarkGfm]}>{opened.body}</ReactMarkdown></article> : <pre>{opened.body}</pre>}</div><div className="modal-actions"><Button onClick={() => { void call('open_path', { path: directory }).catch(reason => report(String(reason))) }}><FolderOpen size={13} />打开目录</Button><Button variant="primary" onClick={() => { onImport(opened); setOpened(undefined) }}>收进文档工坊</Button></div></Modal>}
  </section>
}
