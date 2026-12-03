import { bilibiliHome, bilibiliUrl } from './learning-context.ts'

export interface PreviewHistory { urls: string[]; index: number; revision: number; navigationId: string }
export const initialPreviewHistory = (): PreviewHistory => ({ urls: [bilibiliHome], index: 0, revision: 0, navigationId: '' })

/** 只追踪地址栏操作；跨域官网内部的地址和历史无法由工作台读取。 */
export function navigatePreview(state: PreviewHistory, navigation: { id: string; action: 'navigate' | 'back' | 'forward' | 'reload'; url?: string }): PreviewHistory {
  if (navigation.id === state.navigationId) return state
  const next = { ...state, navigationId: navigation.id }
  if (navigation.action === 'reload') return { ...next, revision: state.revision + 1 }
  if (navigation.action === 'back') return { ...next, index: Math.max(0, state.index - 1) }
  if (navigation.action === 'forward') return { ...next, index: Math.min(state.urls.length - 1, state.index + 1) }
  const url = bilibiliUrl(navigation.url || bilibiliHome)
  if (url === state.urls[state.index]) return { ...next, revision: state.revision + 1 }
  return { ...next, urls: [...state.urls.slice(0, state.index + 1), url], index: state.index + 1 }
}
