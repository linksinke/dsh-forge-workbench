export interface InlineBounds { x: number; y: number; width: number; height: number }
export const nativeOverlayLayoutEvent = 'forge:native-overlay-layout'

/** DOM CSS 像素即默认缩放下的窗口逻辑像素；不再次乘 OS 的 DPI。 */
export function inlineBounds(rect: InlineBounds, viewport: { width: number; height: number }, clip?: InlineBounds): InlineBounds | undefined {
  if (![rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height, ...(clip ? [clip.x, clip.y, clip.width, clip.height] : [])].every(Number.isFinite)) return undefined
  const x = Math.max(0, rect.x, clip?.x ?? 0)
  const y = Math.max(0, rect.y, clip?.y ?? 0)
  const width = Math.min(rect.x + rect.width, viewport.width, clip ? clip.x + clip.width : viewport.width) - x
  const height = Math.min(rect.y + rect.height, viewport.height, clip ? clip.y + clip.height : viewport.height) - y
  if (width < 1 || height < 1) return undefined
  return { x, y, width, height }
}

/** 原生网页不能被 DOM 浮层稳定覆盖；相交时临时隐藏，避免裁切后内容变形或错位。 */
export function avoidInlineOverlays(bounds: InlineBounds, overlays: InlineBounds[], gap = 8): InlineBounds | undefined {
  for (const overlay of overlays) {
    if (![overlay.x, overlay.y, overlay.width, overlay.height].every(Number.isFinite) || overlay.width <= 0 || overlay.height <= 0) continue
    const left = overlay.x - gap, right = overlay.x + overlay.width + gap
    const top = overlay.y - gap, bottom = overlay.y + overlay.height + gap
    const boundsRight = bounds.x + bounds.width, boundsBottom = bounds.y + bounds.height
    if (boundsRight > left && bounds.x < right && boundsBottom > top && bounds.y < bottom) return undefined
  }
  return bounds
}

/** 网页裁切到工作区后，与底栏弹窗重叠时临时隐藏，关闭后恢复原始边界。 */
export function inlineHostBounds(element: HTMLElement) {
  const clip = element.closest('.main-area')?.getBoundingClientRect()
  const bounds = inlineBounds(element.getBoundingClientRect(), { width: innerWidth, height: innerHeight }, clip)
  if (!bounds) return undefined
  const overlays = Array.from(document.querySelectorAll<HTMLElement>('[data-native-overlay]')).filter(value => value.getClientRects().length > 0).map(value => value.getBoundingClientRect())
  return avoidInlineOverlays(bounds, overlays)
}
