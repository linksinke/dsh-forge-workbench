/** 将底栏详情贴合实际触发按钮，同时留出视口安全边距。 */
export function statusPopoverPosition(anchor: { right: number; top: number }, size: { width: number; height: number }, viewport: { width: number; height: number }) {
  const margin = 12
  const gap = 8
  const maxHeight = Math.max(0, Math.min(480, viewport.height - margin * 2, anchor.top - gap - margin))
  return {
    left: Math.max(margin, Math.min(anchor.right - size.width, viewport.width - size.width - margin)),
    top: Math.max(margin, anchor.top - gap - Math.min(size.height, maxHeight)),
    maxHeight,
  }
}
