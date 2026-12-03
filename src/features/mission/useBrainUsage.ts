import { useEffect, useState } from 'react'
import { rpc } from '@/lib/native'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'
import { readProjectionBatch } from './brain-monitor'

interface Projection { asOfSeq: number; values: Record<string, unknown> }
interface Reading { projection: Projection | null; readAt: number; error?: string }

export function useBrainUsage(ids: string[], enabled: boolean) {
  const [readings, setReadings] = useState<Record<string, Reading>>({})
  const [syncing, setSyncing] = useState(false)
  const [lastSync, setLastSync] = useState(0)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  useViewportRefresh(() => setRefreshKey(value => value + 1))
  const key = JSON.stringify([...ids].sort())
  useEffect(() => {
    if (!enabled) { setSyncing(false); return }
    const currentIds = JSON.parse(key) as string[]
    if (!currentIds.length) return
    let disposed = false
    let busy = false
    const refresh = async () => {
      if (busy || document.hidden) return
      busy = true
      setSyncing(true)
      const results = await readProjectionBatch(currentIds, id => rpc<Projection | null>('session/projections', { request: { sessionId: id } }), 3, () => !disposed && !document.hidden)
      if (!disposed) {
        const time = Date.now()
        setReadings(previous => {
          const next: Record<string, Reading> = {}
          for (const item of results) next[item.id] = item.error
            ? { projection: previous[item.id]?.projection || null, readAt: previous[item.id]?.readAt || 0, error: item.error }
            : { projection: item.value || null, readAt: time }
          return next
        })
        const failed = results.filter(item => item.error).length
        setError(failed ? `${failed} 个会话用量读取失败，保留上次数据` : '')
        if (results.some(item => !item.error)) setLastSync(time)
        setSyncing(false)
      }
      busy = false
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 12000)
    const visible = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => { disposed = true; clearInterval(timer); document.removeEventListener('visibilitychange', visible) }
  }, [key, enabled, refreshKey])
  return { readings, syncing, lastSync, error, refresh: () => setRefreshKey(value => value + 1) }
}
