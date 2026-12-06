import { listen } from '@tauri-apps/api/event'
import { nativeOverlayLayoutEvent } from '../features/chat/engine-ui-layout'


/**
 * 监听原生宿主的环境变化，协调浮层定位与恢复。
 *
 * 通过 ResizeObserver 以及窗口的 resize、scroll、focus、pageshow 事件、文档的 visibilitychange 事件，
 * 并结合原生窗口布局事件（forge:native-window-layout）触发重排；原生桥不可用时仅保留 DOM 事件兜底，
 * 延迟到达的原生订阅在宿主销毁后会安全释放。
 *
 * @param element 需要观察尺寸变化的宿主 DOM 元素
 * @param place 触发浮层重新定位的回调
 * @param recover 触发浮层恢复或重建的回调
 * @returns 取消监听并释放全部订阅的清理函数
 */
export function observeNativeHost(element: HTMLElement, place: () => void, recover: () => void) {
  let disposed = false
  let off: (() => void) | undefined
  const observer = new ResizeObserver(place)
  observer.observe(element)
  window.addEventListener('resize', place)
  window.addEventListener('scroll', place, true)
  window.addEventListener(nativeOverlayLayoutEvent, place)
  window.addEventListener('focus', recover)
  window.addEventListener('pageshow', recover)
  document.addEventListener('visibilitychange', place)
  document.addEventListener('visibilitychange', recover)
  void listen('forge:native-window-layout', recover).then(unlisten => {
    if (disposed) unlisten()
    else { off = unlisten; recover() }
  }).catch(() => { /* DOM resize/focus remain available if the bridge is unavailable. */ })
  place()
  return () => {
    disposed = true
    off?.()
    observer.disconnect()
    window.removeEventListener('resize', place)
    window.removeEventListener('scroll', place, true)
    window.removeEventListener(nativeOverlayLayoutEvent, place)
    window.removeEventListener('focus', recover)
    window.removeEventListener('pageshow', recover)
    document.removeEventListener('visibilitychange', place)
    document.removeEventListener('visibilitychange', recover)
  }
}
