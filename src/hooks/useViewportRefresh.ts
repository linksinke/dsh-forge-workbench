import { useEffect, useRef } from 'react'
import { viewDataRefreshEvent } from '@/lib/viewport-refresh'


/**
 * 只订阅当前挂载面板的数据刷新，保留组件选择、筛选、滚动与草稿。
 *
 * 通过 ref 持有最新回调，卸载时自动移除监听；组件重渲染不会重复注册事件。
 *
 * @param refresh 数据刷新回调
 */
export function useViewportRefresh(refresh: () => void) {
  const latest = useRef(refresh)
  latest.current = refresh
  useEffect(() => {
    const read = () => latest.current()
    window.addEventListener(viewDataRefreshEvent, read)
    return () => window.removeEventListener(viewDataRefreshEvent, read)
  }, [])
}
