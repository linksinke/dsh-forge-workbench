import { useEffect, useRef, useState } from 'react'
import { ArrowUp, FolderOpen, HardDrive } from 'lucide-react'
import { Button, Field, Modal, OpenFolder } from '@/components/ui'
import { call, native, rpc } from '@/lib/native'
import type { AppData, EngineStatus } from '@/model'
import { programDirectory, defaultProgramDirectory } from '../mission/program-workspace'
import type { WorkspaceView } from '../mission/scene-sessions'
import type { DirectoryListing } from '../documents/document-library-model'
import '../mission/reporting.css'

type Change = (fn: (data: AppData) => AppData) => Promise<void>


/**
 * 程序工作区设置面板。
 *
 * 展示当前程序工作区目录，并提供目录浏览（分页加载子目录）、地址栏跳转、
 * 选择目录与恢复默认目录等操作；保存时先由原生层规范化目录，引擎运行时
 * 同时登记官方 Workspace，最后持久化到应用数据。
 *
 * @param props 面板属性
 * @param props.data 应用数据，用于读取已保存的程序工作区
 * @param props.persist 应用数据持久化回调
 * @param props.engine 官方引擎状态，用于判断是否需要登记 Workspace
 * @param props.report 操作结果提示回调
 * @returns 程序工作区设置卡片
 */
export function ProgramWorkspacePanel({ data, persist, engine, report }: { data: AppData; persist: Change; engine: EngineStatus; report: (message: string) => void }) {
  const [choosing, setChoosing] = useState(false), [address, setAddress] = useState(programDirectory(data))
  const [listing, setListing] = useState<DirectoryListing>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const sequence = useRef(0), lock = useRef(false)
  const browse = async (directory: string | null, offset = 0) => {
    const request = ++sequence.current
    setBusy(true); setError(''); if (!offset) setListing(undefined)
    try {
      const value = await call<DirectoryListing>('document_directory_entries', { directory, kind: 'directories', offset })
      if (request !== sequence.current) return
      setListing(previous => offset && previous?.directory === value.directory ? { ...value, entries: [...previous.entries, ...value.entries] } : value)
      setAddress(value.directory || '')
    } catch (reason) { if (request === sequence.current) setError(String(reason)) }
    finally { if (request === sequence.current) setBusy(false) }
  }
  useEffect(() => () => { sequence.current++ }, [])
  const save = async (directory: string) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try {
      const canonical = await call<string>('select_document_directory', { directory })
      const workspace = engine.status === 'running' ? (await rpc<{ workspace: WorkspaceView }>('workspace/create', { request: { path: canonical } })).workspace : undefined
      await persist(state => ({ ...state, programWorkspace: { directory: canonical, workspaceId: workspace?.workspaceId, canonicalDirectory: workspace?.path } }))
      setChoosing(false); report(workspace ? '程序工作区已保存并登记到官方引擎；新会话使用此目录' : '程序工作区已保存，连接引擎后登记；新会话使用此目录')
    } catch (reason) { setError(String(reason)) }
    finally { lock.current = false; setBusy(false) }
  }
  return <section className="settings-card">
    <header className="settings-card-head"><FolderOpen size={20}/><div><h2>程序工作区</h2><p>新对话、目标、学习资源和工作报告的默认目录</p></div></header>
    <div className="settings-card-body">
      <code style={{ overflowWrap: 'anywhere' }}>{programDirectory(data)}</code>
      <p className="muted">{data.programWorkspace?.workspaceId ? '已登记官方 Workspace' : '使用默认目录；连接引擎后自动登记'}。已有会话和资料保留原目录。当前先按程序统一绑定，场景仅用于内容分类。</p>
      <div className="settings-actions"><Button disabled={!native || busy} onClick={() => { setChoosing(true); void browse(programDirectory(data)) }}><FolderOpen size={15}/>选择目录</Button><OpenFolder path={programDirectory(data)} report={report}/><Button disabled={!native || busy} onClick={() => { void save(defaultProgramDirectory(data)) }}>恢复默认目录</Button></div>
      {!choosing && error && <p className="error-text" role="alert">{error}</p>}
    </div>
    {choosing && <Modal title="选择程序工作区" onClose={() => { if (!lock.current) { sequence.current++; setChoosing(false) } }}>
      <form onSubmit={event => { event.preventDefault(); if (address.trim()) void browse(address.trim()) }}><Field label="目录地址"><input value={address} onChange={event => setAddress(event.target.value)} placeholder="输入完整目录地址" disabled={busy}/></Field><div className="settings-actions"><Button disabled={busy || !listing?.directory} onClick={() => { void browse(listing?.parent || null) }}><ArrowUp size={14}/>上层</Button><Button disabled={busy} onClick={() => { void browse(null) }}><HardDrive size={14}/>磁盘</Button><Button type="submit" disabled={busy || !address.trim()}>读取目录</Button></div></form>
      <div className="workspace-directory-list">{listing?.entries.map(entry => <button key={entry.path} disabled={busy} onClick={() => { void browse(entry.path) }}><FolderOpen size={14}/> {entry.name}</button>)}{listing?.nextOffset != null && <Button disabled={busy} onClick={() => { void browse(listing.directory, listing.nextOffset!) }}>加载更多目录</Button>}</div>
      {busy && <p role="status">正在读取或登记目录…</p>}{error && <p role="alert">{error}</p>}
      <div className="modal-actions"><Button disabled={busy} onClick={() => setChoosing(false)}>取消</Button><Button variant="primary" disabled={busy || !listing?.directory} onClick={() => { if (listing?.directory) void save(listing.directory) }}>使用此目录</Button></div>
    </Modal>}
  </section>
}
