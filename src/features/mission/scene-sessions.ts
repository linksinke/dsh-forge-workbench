import type { AppData } from '../../model/index.ts'
import { programDirectory } from './program-workspace.ts'

export interface SceneSessionBinding {
  scope?: 'program'
  id: string
  root: string
  sceneId: string
  sceneDirectory: string
  directory: string
  sessionId: string
  workspaceId?: string
  canonicalDirectory?: string
  status: 'preparing' | 'verified'
}
export interface WorkspaceView { workspaceId: string; path: string; sessionIds: readonly string[] }
export type Persist = (change: (data: AppData) => AppData) => Promise<void>
export type EngineRpc = <T>(method: string, args: Record<string, unknown>) => Promise<T>
export const sameDirectory = (a: string, b: string) => {
  const normalize = (s: string) => s.replaceAll('\\', '/').replace(/\/+$/, '')
  const left = normalize(a), right = normalize(b)
  return /^[a-z]:\//i.test(left) || left.startsWith('//') ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** Official workspace/create resolves realpath; never rewrite registry files or old session cwd. */
export function sceneSessionService(current: () => AppData | undefined, persist: Persist, rpc: EngineRpc, uid: () => string) {
  const creating = new Map<string, Promise<{ sessionId: string }>>()
  return (sceneId: string, directory?: string, reservedId?: string): Promise<{ sessionId: string }> => {
    const snapshot = current()
    const scene = snapshot?.scenes.find(s => s.id === sceneId)
    if (!snapshot || !scene) return Promise.reject(new Error('场景已不存在，请重新选择'))
    const defaultDirectory = programDirectory(snapshot)
    const path = directory || defaultDirectory
    const program = path === defaultDirectory
    const key = JSON.stringify([snapshot.portableRoot, sceneId, path, reservedId || 'interactive'])
    const inFlight = creating.get(key)
    if (inFlight) return inFlight
    const guard = (state = current()) => {
      if (!state || state.portableRoot !== snapshot.portableRoot || !state.scenes.some(s => s.id === sceneId && (program || s.directory === scene.directory))) throw new Error('场景目录已改变，本次创建停止；请重新创建会话')
      if (program && programDirectory(state) !== defaultDirectory) throw new Error('程序工作区目录已改变，本次创建停止；请重新创建会话')
      if (!program && path !== scene.directory && !state.missions.some(m => m.sceneId === sceneId && m.directory === path && (!reservedId || m.sessionId === reservedId || state.sceneSessions?.some(b => b.id === reservedId && b.sessionId === m.sessionId)))) throw new Error('目标目录尚未保存，不能创建会话')
    }
    const job = (async () => {
      guard()
      const previous = current()?.sceneSessions?.find(b => b.root === snapshot.portableRoot && b.sceneId === sceneId && (program && b.scope === 'program' || b.sceneDirectory === scene.directory) && b.directory === path && (reservedId ? b.id === reservedId : b.status === 'preparing'))
      let binding: SceneSessionBinding = previous || { id: reservedId || uid(), root: snapshot.portableRoot, sceneId, sceneDirectory: scene.directory, directory: path, sessionId: reservedId || '', status: 'preparing', scope: program ? 'program' : undefined }
      binding = { ...binding, sessionId: binding.sessionId || binding.id }
      const save = async () => {
        const next = binding
        await persist(state => { guard(state); return { ...state, ...(program ? { programWorkspace: { directory: path, workspaceId: next.workspaceId, canonicalDirectory: next.canonicalDirectory } } : {}), sceneSessions: [...(state.sceneSessions || []).filter(b => b.id !== next.id), next] } })
        guard()
      }
      await save() // reserve identity durably before any engine mutation
      const { workspace } = await rpc<{ workspace: WorkspaceView }>('workspace/create', { request: { path } })
      guard()
      binding = { ...binding, workspaceId: workspace.workspaceId, canonicalDirectory: workspace.path, status: 'preparing' }
      await save()
      const created = await rpc<{ sessionId: string }>('session/create', { request: { workspaceId: workspace.workspaceId, sessionId: binding.sessionId } })
      guard()
      binding = { ...binding, sessionId: created.sessionId }
      await save() // always adopt the actual returned identity, including on recovery
      const [membership, sessions] = await Promise.all([
        rpc<{ workspace: WorkspaceView }>('workspace/create', { request: { path } }),
        rpc<{ items: { sessionId: string; cwd?: string }[] }>('session/list', { _request: {} }),
      ])
      guard()
      const actual = sessions.items.find(s => s.sessionId === created.sessionId)
      if (membership.workspace.workspaceId !== workspace.workspaceId || !membership.workspace.sessionIds.includes(created.sessionId) || !actual?.cwd || !sameDirectory(actual.cwd, workspace.path)) throw new Error('会话归属或目录尚未核对成功，已保留创建标识；请重试核对')
      binding = { ...binding, status: 'verified' }
      await save()
      return created
    })().finally(() => creating.delete(key))
    creating.set(key, job)
    return job
  }
}

export function bindingLabel(data: AppData, sceneId: string, sessionId: string, cwd?: string): string {
  const scene = data.scenes.find(s => s.id === sceneId)
  const binding = data.sceneSessions?.find(b => b.sessionId === sessionId && b.root === data.portableRoot && b.status === 'verified' && (b.scope === 'program' || data.scenes.some(s => s.id === b.sceneId && s.directory === b.sceneDirectory)))
  if (binding && cwd && binding.canonicalDirectory && !sameDirectory(cwd, binding.canonicalDirectory)) return '会话目录与已登记绑定不一致 · 待核对'
  if (binding?.scope === 'program') return '程序工作区 · 创建时已核对 Workspace'
  if (binding) return `${binding.sceneId === sceneId ? '当前场景' : data.scenes.find(s => s.id === binding.sceneId)?.title || '其他场景'} · ${cwd ? '创建时已核对 Workspace' : '已保存 Workspace 绑定 · 等待目录核对'}`
  if (!cwd) return '等待目录核对'
  return scene && sameDirectory(scene.directory, cwd) ? '同场景目录 · 旧会话 Workspace 归属未核对' : '原会话目录 · 与当前场景不同'
}

export function validateSceneSessions(value: unknown): SceneSessionBinding[] {
  if (value === undefined) return []
  if (Array.isArray(value) && value.some(b => b?.scope !== undefined && b.scope !== 'program')) throw new Error('会话绑定范围损坏，原数据已保留')
  if (!Array.isArray(value) || value.some(b => !b || ['id', 'root', 'sceneId', 'sceneDirectory', 'directory', 'sessionId'].some(k => typeof b[k] !== 'string') || !['preparing', 'verified'].includes(b.status) || ['workspaceId', 'canonicalDirectory'].some(k => b[k] !== undefined && typeof b[k] !== 'string') || b.status === 'verified' && (!b.workspaceId || !b.canonicalDirectory)) || new Set(value.map(b => b.id)).size !== value.length) throw new Error('场景会话绑定记录损坏，原数据已保留')
  return value
}
