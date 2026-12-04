import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { nativeOverlayLayoutEvent } from '@/features/chat/engine-ui-layout'
import './conversation-expand.css'


/**
 * 对话区域展开/收起切换按钮。
 *
 * 通过切换目标区域的 `data-conversation-expanded` 属性改变对话界面高度，
 * 并在状态变化或组件卸载时派发原生覆盖层布局事件，驱动原生层重新排版。
 * 展开只发生在展示层，保留已挂载的面板、已保存的分割比例与对话内容。
 *
 * @param props.region 需要切换展开状态的对话区域元素引用。
 * @returns 带无障碍标签与展开状态的切换按钮元素。
 */
export function ConversationExpandButton({ region }: { region: RefObject<HTMLElement | null> }) {
  const [expanded, setExpanded] = useState(false)
  const appliedRegion = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const element = region.current
    appliedRegion.current = element
    element?.toggleAttribute('data-conversation-expanded', expanded)
    window.dispatchEvent(new Event(nativeOverlayLayoutEvent))
  }, [expanded, region])
  useLayoutEffect(() => {
    return () => {
      appliedRegion.current?.removeAttribute('data-conversation-expanded')
      window.dispatchEvent(new Event(nativeOverlayLayoutEvent))
    }
  }, [region])
  const label = expanded ? '向下恢复对话原高度' : '向上展开对话至顶部'
  return <button type="button" className="conversation-expand-button" aria-label={label} title={label} aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d={expanded ? 'M2 4h8L6 9z' : 'M2 8h8L6 3z'} fill="currentColor" /></svg>
  </button>
}
