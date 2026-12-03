import type { AppData } from '../../model/index.ts'
import { missionLabels } from './missions.ts'

export interface MonitorSession {
  sessionId: string
  running: boolean
  updatedAt?: number
  cwd?: string
  projections?: { values: Record<string, unknown> }
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

export function sessionTitle(session: MonitorSession, values = session.projections?.values || {}) {
  return typeof values.title === 'string' && values.title.trim() ? values.title : `会话 ${session.sessionId.slice(0, 8)}`
}

/** 官方四个互斥用量桶，不重复累加 reasoning / decode。缺失不等于零。 */
export function sessionUsage(values: Record<string, unknown> = {}) {
  const usage = object(values.tokenUsage)
  const stats = object(values.sessionStats)
  const next = object(object(values.modelSelection).next)
  const input = number(usage.uncachedInputTokens)
  const output = number(usage.outputTokens)
  const cacheRead = number(usage.cacheReadTokens)
  const cacheWrite = number(usage.cacheWriteTokens)
  const buckets = [input, output, cacheRead, cacheWrite]
  const total = buckets.every(value => value !== undefined) ? (buckets as number[]).reduce((sum, value) => sum + value, 0) : undefined
  const decodeMs = number(stats.decodeMs)
  const decode = number(stats.decodeTokens)
  return {
    input, output, cacheRead, cacheWrite, total, decode,
    turns: number(stats.turns), steps: number(stats.steps),
    speed: decodeMs && decode !== undefined ? decode / (decodeMs / 1000) : undefined,
    model: typeof next.provider === 'string' && typeof next.model === 'string' ? `${next.provider} / ${next.model}` : '—',
  }
}

export function formatUsage(value: number | undefined) {
  if (value === undefined) return '—'
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`
  return String(Math.round(value))
}

export function recentSessions<T extends MonitorSession>(sessions: T[], limit = 30): T[] {
  return [...sessions].sort((a, b) => Number(b.running) - Number(a.running) || (b.updatedAt || 0) - (a.updatedAt || 0) || a.sessionId.localeCompare(b.sessionId)).slice(0, limit)
}

export function defaultBrainSession(sessions: MonitorSession[], directory: string) {
  const key = (path: string) => path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  // 不把其他目录的会话当作当前场景的默认会话。
  return recentSessions(sessions.filter(session => session.cwd && key(session.cwd) === key(directory)), 1)[0]?.sessionId || ''
}

export interface WatchedWork {
  id: string
  nodeId: string
  kind: 'mission' | 'task'
  title: string
  detail: string
  state: 'active' | 'attention' | 'todo' | 'done' | 'stopped'
  label: string
  sessionId?: string
  sceneId: string
  updatedAt: string
}

export function watchedWork(data: Pick<AppData, 'missions' | 'tasks'>): WatchedWork[] {
  const missions: WatchedWork[] = data.missions.map(mission => {
    const done = mission.status === 'verify' && mission.verification?.status === 'pass'
    const state = done ? 'done' : mission.status === 'cancelled' ? 'stopped' : ['input', 'error', 'verify', 'recovering'].includes(mission.status) ? 'attention' : mission.status === 'running' ? 'active' : 'todo'
    return { id: mission.id, nodeId: `mission:${mission.id}`, kind: 'mission', title: mission.title, detail: mission.lastError || mission.verification?.summary || mission.goal, state, label: done ? '产物已核验' : missionLabels[mission.status], sessionId: mission.sessionId, sceneId: mission.sceneId, updatedAt: mission.updatedAt }
  })
  const tasks: WatchedWork[] = data.tasks.map(task => ({ id: task.id, nodeId: `task:${task.id}`, kind: 'task', title: task.title, detail: task.detail, state: task.status === 'doing' ? 'active' : task.status === 'done' ? 'done' : 'todo', label: { todo: '待办', doing: '进行中', done: '已完成' }[task.status], sceneId: task.sceneId, updatedAt: task.updatedAt }))
  const priority = { attention: 0, active: 1, todo: 2, done: 3, stopped: 4 }
  return [...missions, ...tasks].sort((a, b) => priority[a.state] - priority[b.state] || b.updatedAt.localeCompare(a.updatedAt))
}

/** 顶栏、中枢盯盘、完整对话使用同一工作口径；会话运行数另由官方会话列表提供。 */
export function workSummary(data: Pick<AppData, 'missions' | 'tasks'>) {
  const work = watchedWork(data)
  return {
    active: work.filter(item => item.state === 'active'),
    attention: work.filter(item => item.state === 'attention'),
    todo: work.filter(item => item.state === 'todo'),
    unfinished: work.filter(item => item.state !== 'done' && item.state !== 'stopped'),
    work,
  }
}

/** 有界并发，单个会话出错仍收集其他会话；用于避免一口气打开 30 个读取。 */
export async function readProjectionBatch<T>(ids: string[], read: (id: string) => Promise<T>, concurrency = 3, shouldContinue = () => true) {
  let cursor = 0
  const results: { id: string; value?: T; error?: string }[] = []
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), ids.length) }, async () => {
    while (cursor < ids.length && shouldContinue()) {
      const id = ids[cursor++]
      try { results.push({ id, value: await read(id) }) }
      catch (error) { results.push({ id, error: String(error) }) }
    }
  }))
  return results
}
