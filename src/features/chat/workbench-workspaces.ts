import type { AppData } from '../../model/index.ts'
import { sameDirectory, type EngineRpc, type Persist, type WorkspaceView } from '../mission/scene-sessions.ts'

export interface WorkbenchChatBinding {
  id: string; scope: string; root: string; sourceSession: string; directory: string; sessionId: string
  status: 'preparing' | 'verified'; active: boolean; workspaceId?: string; canonicalDirectory?: string
}
export interface WorkbenchChats { bindings: WorkbenchChatBinding[]; selections?: Record<string, string> }
export const validWorkspaceDirectory = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096 && /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(value) && !/[\x00-\x1f\x7f]/.test(value) && !value.split(/[\\/]/).includes('..')
export function validateWorkbenchChats(value: unknown): WorkbenchChats {
  if (value === undefined) return { bindings: [] }
  const state = value as WorkbenchChats
  if (state?.selections !== undefined && (!state.selections || typeof state.selections !== 'object' || Array.isArray(state.selections) || Object.entries(state.selections).some(([scope, id]) => !/^[a-zA-Z0-9_:-]{1,96}$/.test(scope) || typeof id !== 'string' || !id || id.length > 256 || /[\x00-\x1f\x7f]/.test(id)))) throw Error('工作台会话选择记录损坏，原记录已保留')
  if (!state || !Array.isArray(state.bindings) || state.bindings.length > 500 || new Set(state.bindings.map(item => item?.id)).size !== state.bindings.length || state.bindings.some(item => !item || !/^[a-zA-Z0-9_-]{1,96}$/.test(item.id) || !/^[a-zA-Z0-9_:-]{1,96}$/.test(item.scope) || !validWorkspaceDirectory(item.root) || !validWorkspaceDirectory(item.directory) || typeof item.sourceSession !== 'string' || typeof item.sessionId !== 'string' || !item.sessionId || typeof item.active !== 'boolean' || !['preparing', 'verified'].includes(item.status) || item.status === 'verified' && (!item.workspaceId || !validWorkspaceDirectory(item.canonicalDirectory)) || item.workspaceId !== undefined && typeof item.workspaceId !== 'string')) throw Error('工作台对话工作区记录损坏，原记录已保留')
  return state
}
export function activeWorkbenchChat(data: AppData, scope: string, sourceSession: string) {
  return data.workbenchChats?.bindings.slice().reverse().find(item => item.root === data.portableRoot && item.scope === scope && item.sourceSession === sourceSession && item.active)
}
/** Every directory change creates a new session; original task sessions are never moved or replayed. */
export function workbenchWorkspaceService(current: () => AppData | undefined, persist: Persist, rpc: EngineRpc, uid: () => string) {
  const jobs = new Map<string, Promise<WorkbenchChatBinding>>()
  return (scope: string, sourceSession: string, directory: string) => {
    const root = current()?.portableRoot
    if (!root || !/^[a-zA-Z0-9_:-]{1,96}$/.test(scope) || !validWorkspaceDirectory(directory) || sourceSession.length > 256 || /[\x00-\x1f\x7f]/.test(sourceSession)) return Promise.reject(Error('工作区目录或对话范围无效'))
    const key = JSON.stringify([root, scope, sourceSession, directory]), pending = jobs.get(key)
    if (pending) return pending
    const job = (async () => {
      const read = () => { const state = current(); if (!state || state.portableRoot !== root) throw Error('程序根已变化，工作区绑定停止'); return state }
      let binding = read().workbenchChats?.bindings.slice().reverse().find(item => item.root === root && item.scope === scope && item.sourceSession === sourceSession && sameDirectory(item.directory, directory) && item.status === 'preparing')
      if (!binding) {
        if ((read().workbenchChats?.bindings.length || 0) >= 500) throw Error('工作台工作区绑定已达500条，历史保留；请先归档')
        const id = uid()
        binding = { id, scope, root, sourceSession, directory, sessionId: `wb-${id}`, status: 'preparing', active: false }
        const saved = binding
        await persist(data => { read(); if (data.portableRoot !== root) throw Error('程序根已变化'); return { ...data, workbenchChats: { ...data.workbenchChats, bindings: [...(data.workbenchChats?.bindings || []), saved] } } })
      }
      const patch = async (change: Partial<WorkbenchChatBinding>) => {
        const id = binding!.id
        await persist(data => {
          read(); const existing = data.workbenchChats?.bindings.find(item => item.id === id)
          if (data.portableRoot !== root || !existing || existing.directory !== directory) throw Error('工作区绑定已变化')
          binding = { ...existing, ...change }
          return { ...data, workbenchChats: { ...data.workbenchChats, bindings: data.workbenchChats!.bindings.map(item => item.id === id ? binding! : change.active && item.root === root && item.scope === scope && item.sourceSession === sourceSession ? { ...item, active: false } : item) } }
        })
      }
      const { workspace } = await rpc<{ workspace: WorkspaceView }>('workspace/create', { request: { path: directory } }); read()
      await patch({ workspaceId: workspace.workspaceId, canonicalDirectory: workspace.path })
      const result = await rpc<{ sessionId: string }>('session/create', { request: { workspaceId: workspace.workspaceId, sessionId: binding.sessionId } }); read()
      await patch({ sessionId: result.sessionId })
      const [membership, sessions] = await Promise.all([
        rpc<{ workspace: WorkspaceView }>('workspace/create', { request: { path: directory } }),
        rpc<{ items: { sessionId: string; cwd?: string }[] }>('session/list', { _request: {} }),
      ]); read()
      const actual = sessions.items.find(item => item.sessionId === binding!.sessionId)
      if (membership.workspace.workspaceId !== workspace.workspaceId || !sameDirectory(membership.workspace.path, workspace.path) || !membership.workspace.sessionIds.includes(binding.sessionId) || !actual?.cwd || !sameDirectory(actual.cwd, workspace.path)) throw Error('实际会话工作区尚未核对；绑定标识已保存，可重试')
      await patch({ status: 'verified', active: true }); return binding
    })().finally(() => jobs.delete(key))
    jobs.set(key, job); return job
  }
}
