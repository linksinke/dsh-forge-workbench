export type PluginPhase = 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null

export interface PluginRow {
  entryId: string | null
  moduleName: string
  enabled: boolean | 'conditional'
  fiberPhase: PluginPhase
  condition?: string
  diagnostic?: string
  meta?: { title?: Record<string, string>; description?: Record<string, string> }
}

export interface PluginInventory {
  entries: PluginRow[]
  managementAvailable?: boolean
  agentPresets?: { id: string; name?: string; isDefault: boolean; broken?: string; rows: PluginRow[] }[]
}

export interface SessionSkill {
  name: string
  description: string
  path?: string
  whenToUse?: string
  modelInvocable: boolean
}

export interface SkillSession {
  sessionId: string
  cwd?: string
  projections?: { values: { title?: unknown; name?: unknown } }
}

type CatalogRpc = <T>(method: string, args?: Record<string, unknown>) => Promise<T>

export const readPluginInventory = (request: CatalogRpc) => request<PluginInventory>('pluginInventory/list', {})
export function readSessionSkills(request: CatalogRpc, sessionId: string) {
  if (!sessionId) return Promise.reject(new Error('请先选择已有会话'))
  return request<{ skills: SessionSkill[] }>('skills/list', { request: { sessionId } })
}

export function pluginState(row: Pick<PluginRow, 'enabled' | 'fiberPhase'>): string {
  if (row.enabled === false) return '已停用'
  if (row.enabled === 'conditional') return '按会话条件启用'
  return row.fiberPhase === null ? '已启用 · 尚未挂载' : {
    pending: '等待启动', loading: '加载中', active: '运行中', failed: '启动失败', unloading: '卸载中',
  }[row.fiberPhase]
}

export function skillSessionTitle(session: SkillSession): string {
  const value = session.projections?.values
  return String(value?.title || value?.name || `会话 ${session.sessionId.slice(0, 8)}`)
}
