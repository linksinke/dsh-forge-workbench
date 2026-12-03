import type { EngineStatus, WorkNotification } from '../model/index.ts'

export type SavePhase = 'loading' | 'pending' | 'saving' | 'saved' | 'error'
export interface SessionSnapshot {
  loaded: boolean
  syncing: boolean
  lastSync?: number
  generation?: number
  error?: string
}
export interface RuntimeSnapshot {
  sampledAt: number
  uptimeSeconds: number
  supported: boolean
  scope: string
  cpuPercent: number | null
  memoryBytes: number | null
  totalMemoryBytes: number | null
  logicalCpuCount: number | null
  processCount: number | null
  sampledProcessCount: number
  partial: boolean
  warning: string | null
}
export type StatusPanel = 'sessions' | 'running' | 'storage' | 'engine' | 'resources' | 'more'

export function sessionSummary(sessions: { running: boolean }[], snapshot: SessionSnapshot, engine: EngineStatus, time: number) {
  const stale = !snapshot.loaded || engine.status !== 'running' || engine.connected === false || Boolean(snapshot.error) ||
    !snapshot.lastSync || !Number.isFinite(snapshot.lastSync) || time < snapshot.lastSync || time - snapshot.lastSync > 12_000 ||
    (engine.generation !== undefined && snapshot.generation !== engine.generation)
  return { stale, total: stale ? null : sessions.length, running: stale ? null : sessions.filter(session => session.running).length }
}
export function formatUptime(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60].map(value => String(value).padStart(2, '0')).join(':')
}
export function formatPercent(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) || value < 0 ? '—' : `${Math.round(value * 10) / 10}%`
}
export function memoryPercent(snapshot?: RuntimeSnapshot) {
  if (snapshot?.memoryBytes == null || snapshot.totalMemoryBytes == null || snapshot.totalMemoryBytes <= 0 || snapshot.memoryBytes < 0) return null
  const result = snapshot.memoryBytes / snapshot.totalMemoryBytes * 100
  return Number.isFinite(result) ? result : null
}
export function formatBytes(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return '—'
  return value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : `${(value / 1024 ** 2).toFixed(1)} MB`
}
export function completionUpdates(seen: Set<string> | undefined, notifications: WorkNotification[]) {
  const known = new Set([...(seen || []), ...notifications.map(item => item.id)])
  const additions = seen ? notifications.filter(item => !seen.has(item.id) && ['ended', 'verified', 'done'].includes(item.event)) : []
  return { known, additions }
}
