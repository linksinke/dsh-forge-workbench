export interface BrainLayout {
  version: 1
  dockWidth: number | null
  quickChatHeight: number | null
  monitorHeight: number | null
  dockCollapsed: boolean
  quickChatOpen: boolean
}
export const defaultBrainLayout: BrainLayout = { version: 1, dockWidth: null, quickChatHeight: null, monitorHeight: null, dockCollapsed: false, quickChatOpen: false }
export function parseBrainLayout(text: string | null): BrainLayout {
  try {
    const value = JSON.parse(text || 'null')
    if (!value || value.version !== 1) return { ...defaultBrainLayout }
    const extent = (input: unknown) => typeof input === 'number' && Number.isFinite(input) && input > 0 && input <= 20_000 ? input : null
    return { version: 1, dockWidth: extent(value.dockWidth), quickChatHeight: extent(value.quickChatHeight), monitorHeight: extent(value.monitorHeight), dockCollapsed: value.dockCollapsed === true, quickChatOpen: value.quickChatOpen === true }
  } catch { return { ...defaultBrainLayout } }
}

/** 保存用户偏好尺寸；窗口缩小时只限制实际显示尺寸，不改写偏好。 */
export function paneExtent(preferred: number | null | undefined, total: number, divider: number, minimum: number, otherMinimum: number, initialRatio: number) {
  const usable = Math.max(0, Number.isFinite(total) ? total - divider : 0)
  const scale = Math.min(1, usable / Math.max(1, minimum + otherMinimum))
  const min = minimum * scale
  const max = Math.max(min, usable - otherMinimum * scale)
  const value = typeof preferred === 'number' && Number.isFinite(preferred) ? preferred : usable * initialRatio
  return { value: Math.min(max, Math.max(min, value)), min, max }
}
