import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { WorkTrackingContext } from '../mission/WorkTracking'
import { call, native, rpc } from '../../lib/native'
import { uid } from '../../model'
import { activeWorkbenchChat, validWorkspaceDirectory, workbenchWorkspaceService } from './workbench-workspaces'


/**
 * 工作台对话工作区绑定 Hook。
 *
 * 读取当前工作追踪上下文，解析指定作用域与来源会话对应的独立对话绑定，
 * 并提供绑定、解绑以及选择记忆等操作。
 *
 * @param scope 工作台作用域标识，用于区分各工作台独立的对话
 * @param sourceSession 来源会话 ID，用于定位该对话的工作区绑定
 * @returns 追踪上下文、当前绑定、工作区服务、解绑/记忆操作及刷新状态
 */
export function useChatWorkspace(scope: string, sourceSession: string) {
  const tracking = useContext(WorkTrackingContext)
  const [revision, refresh] = useState(0)
  const current = tracking?.current()
  const binding = current && activeWorkbenchChat(current, scope, sourceSession)
  const savedSelection = current?.workbenchChats?.selections?.[scope]
  const bind = useMemo(() => tracking && workbenchWorkspaceService(tracking.current, tracking.persist, rpc, uid), [tracking])
  const deactivate = async () => {
    if (!tracking || !binding) return
    await tracking.persist(data => ({ ...data, workbenchChats: { ...data.workbenchChats, bindings: (data.workbenchChats?.bindings || []).map(item => item.id === binding.id ? { ...item, active: false } : item) } }))
    refresh(value => value + 1)
  }
  const remember = async (id: string) => {
    if (!tracking || binding) return
    await tracking.persist(data => ({ ...data, workbenchChats: { bindings: data.workbenchChats?.bindings || [], selections: { ...data.workbenchChats?.selections, [scope]: id } } }))
  }
  return { tracking, binding, bind, deactivate, revision, refresh, savedSelection, remember }
}
export function ChatWorkspaceBar({ scope, sourceSession, effectiveSession, connected, workspace }: {
  scope: string; sourceSession: string; effectiveSession: string; connected: boolean; workspace: ReturnType<typeof useChatWorkspace>
}) {
  const { tracking, binding, bind, deactivate, refresh } = workspace
  const [directory, setDirectory] = useState(''), [actual, setActual] = useState(''), [editing, setEditing] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let active = true; setActual(''); setError(''); setEditing(false)
    if (connected && effectiveSession) void rpc<{ items: { sessionId: string; cwd?: string }[] }>('session/list', { _request: {} }).then(result => {
      if (active) { const cwd = result.items.find(item => item.sessionId === effectiveSession)?.cwd || ''; setActual(cwd); setDirectory(cwd) }
    }).catch(() => { if (active) setError('实际目录尚未读取，可连接后重试') })
    return () => { active = false }
  }, [connected, effectiveSession, scope, workspace.revision])
  if (!tracking || !native) return null
  async function submit() {
    if (!bind || busy) return
    setBusy(true); setError('')
    try { await bind(scope, sourceSession, directory.trim()); if (mounted.current) { refresh(value => value + 1); setEditing(false) } }
    catch (reason) { if (mounted.current) setError(String(reason)) }
    finally { if (mounted.current) setBusy(false) }
  }
  return <div className="chat-workspace-bar">
    <div><FolderOpen size={13}/><span title={actual || binding?.canonicalDirectory}>{actual || (connected ? '尚未绑定工作区' : '连接后读取工作区')}</span><button disabled={!connected || busy} onClick={() => { setDirectory(actual || binding?.directory || ''); setEditing(value => !value) }}>指定工作区</button>{actual && <button title="打开工作目录" onClick={() => { void call('open_path', { path: actual }).catch(reason => setError(String(reason))) }}>打开</button>}{binding && <button disabled={busy} onClick={() => { void deactivate().catch(reason => setError(String(reason))) }}>返回原对话</button>}</div>
    {editing && <form onSubmit={event => { event.preventDefault(); void submit() }}><input aria-label={`${scope}对话工作区`} placeholder="指定此对话的完整工作目录" value={directory} onChange={event => setDirectory(event.target.value)} disabled={busy}/><button disabled={!connected || busy || !validWorkspaceDirectory(directory.trim())}>{busy ? '核对中…' : '新建独立对话'}</button><small>新目录使用新会话。已启动任务继续保留原工作区、上下文与进度。</small></form>}
    {error && <p role="alert">{error}</p>}
    {binding && <small>当前是此工作台的独立对话，原任务对话可随时返回。</small>}
  </div>
}
