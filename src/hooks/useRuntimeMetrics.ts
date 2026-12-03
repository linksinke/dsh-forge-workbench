import { useEffect, useRef, useState } from 'react'
import { call, native } from '@/lib/native'
import type { RuntimeSnapshot } from '@/lib/statusbar-model'
import { useViewportRefresh } from './useViewportRefresh'



/**
 * 轮询并维护原生运行时指标状态。
 *
 * 在原生环境中间隔拉取 `runtime_metrics` 快照（页面可见约 3 秒，隐藏时降频至 15 秒），
 * 页面重新可见或触发视口刷新时立即补采；预览环境下不发起轮询，仅返回 `preview: true`。
 *
 * @returns 运行时快照、是否过期、错误信息、按本地时钟推算的运行时长、预览标记及手动刷新函数
 */
export function useRuntimeMetrics() {
  const [sample, setSample] = useState<{ snapshot: RuntimeSnapshot; received: number }>()
  const [error, setError] = useState('')
  const [clock, setClock] = useState(() => performance.now())
  const refresh = useRef(() => {})
  useViewportRefresh(() => refresh.current())
  useEffect(() => {
    const ticker = setInterval(() => setClock(performance.now()), 1000)
    if (!native) return () => clearInterval(ticker)
    let disposed = false, busy = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (disposed || busy) return
      busy = true
      clearTimeout(timer)
      try {
        const snapshot = await call<RuntimeSnapshot>('runtime_metrics')
        if (!disposed) { setSample({ snapshot, received: performance.now() }); setClock(performance.now()); setError('') }
      } catch (reason) { if (!disposed) setError(String(reason)) }
      finally { busy = false; if (!disposed) timer = setTimeout(() => { void poll() }, document.hidden ? 15_000 : 3000) }
    }
    refresh.current = () => { void poll() }
    const visible = () => { if (!document.hidden) void poll() }
    document.addEventListener('visibilitychange', visible)
    void poll()
    return () => { disposed = true; clearTimeout(timer); clearInterval(ticker); refresh.current = () => {}; document.removeEventListener('visibilitychange', visible) }
  }, [])
  const stale = Boolean(sample && (error || clock - sample.received > (document.hidden ? 45_000 : 12_000)))
  return {
    snapshot: sample?.snapshot, stale, error,
    uptimeSeconds: sample ? sample.snapshot.uptimeSeconds + Math.max(0, (clock - sample.received) / 1000) : null,
    preview: !native,
    refresh: () => refresh.current(),
  }
}
