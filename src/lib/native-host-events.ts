import { listen } from '@tauri-apps/api/event'
import { nativeOverlayLayoutEvent } from '../features/chat/engine-ui-layout'

/** Late native subscriptions are disposed safely when the host has gone away. */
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
