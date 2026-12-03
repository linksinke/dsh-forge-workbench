import { useEffect, useRef, useState } from 'react'
import { call, native } from '@/lib/native'
import type { BalanceApi, BalanceResult } from '@/lib/account-balance-model'
import { useViewportRefresh } from './useViewportRefresh'

export interface AccountBalanceState {
  result?: BalanceResult
  lastGood?: Extract<BalanceResult, { status: 'ready' }>
  loading: boolean
  available: boolean
  refresh: () => void
}

const nativeApi: BalanceApi = { available: native, read: force => call('account_balance', { force }) }


/**
 * 账户余额查询 Hook
 *
 * 启用时按 30 秒周期轮询余额，并在页面重新可见或视口刷新时立即补查。
 * 保留最近一次成功结果（lastGood）用于失败时的降级展示，未配置时清空该结果。
 *
 * @param enabled 是否启用余额查询与轮询
 * @param api 余额查询适配器，默认使用原生 `account_balance` 命令
 * @returns 当前查询结果、最近一次成功结果、加载状态、可用性及手动刷新方法
 */
export function useAccountBalance(enabled: boolean, api: BalanceApi = nativeApi): AccountBalanceState {
  const [result, setResult] = useState<BalanceResult>()
  const [lastGood, setLastGood] = useState<Extract<BalanceResult, { status: 'ready' }>>()
  const [loading, setLoading] = useState(false)
  const refresh = useRef(() => {})
  useViewportRefresh(() => { if (enabled) refresh.current() })
  useEffect(() => {
    if (!enabled || !api.available) { setLoading(false); return }
    let disposed = false, busy = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async (force = false) => {
      if (disposed || busy || document.hidden) return
      busy = true
      clearTimeout(timer)
      setLoading(true)
      try {
        const value = await api.read(force)
        if (!disposed) { setResult(value); if (value.status === 'ready') setLastGood(value); else if (value.status === 'not-configured') setLastGood(undefined) }
      } catch {
        if (!disposed) setResult({ provider: 'DeepSeek', source: 'direct', status: 'error', code: 'transport', message: '余额查询暂不可用，请稍后重试' })
      } finally {
        busy = false
        if (!disposed) { setLoading(false); timer = setTimeout(() => { void poll() }, 30_000) }
      }
    }
    refresh.current = () => { void poll(true) }
    const visible = () => { if (!document.hidden) void poll() }
    document.addEventListener('visibilitychange', visible)
    void poll()
    return () => { disposed = true; clearTimeout(timer); refresh.current = () => {}; document.removeEventListener('visibilitychange', visible) }
  }, [enabled, api])
  return { result, lastGood, loading, available: api.available, refresh: () => refresh.current() }
}
