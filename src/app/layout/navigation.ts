/**
 * 顶部导航信息架构：图标入口常显，指令台统一关系与命令编排。
 * 同一画布承载节点关系与命令编辑。
 */

import { isFixedNavigationPage, type AppData, type Page } from '../../model/index.ts'

export type NavigationDropSide = 'before' | 'after'

/** 指针命中可排序区后，按图标中点选择插入位置；固定区不参与。 */
export function navigationDropAt(items: { page: Page; left: number; right: number }[], source: Page, x: number): { page: Page; side: NavigationDropSide } | null {
  const targets = items.filter(item => item.page !== source && !isFixedNavigationPage(item.page))
  if (isFixedNavigationPage(source) || !Number.isFinite(x) || !targets.length) return null
  const next = targets.find(item => x < (item.left + item.right) / 2)
  return next ? { page: next.page, side: 'before' } : { page: targets[targets.length - 1].page, side: 'after' }
}

export function moveNavigationItem(order: Page[], source: Page, target: Page, side: NavigationDropSide): Page[] {
  if (source === target || isFixedNavigationPage(source) || isFixedNavigationPage(target) || !order.includes(source) || !order.includes(target)) return order
  const next = order.filter(page => page !== source)
  const targetIndex = next.indexOf(target)
  next.splice(targetIndex + (side === 'after' ? 1 : 0), 0, source)
  return next.every((page, index) => page === order[index]) ? order : next
}

export function workingNavigationPages(
  data: Pick<AppData, 'missions' | 'tasks' | 'operations'>,
  sessions: { running: boolean }[],
): Page[] {
  const pages = new Set<Page>()
  for (const mission of data.missions) {
    if (!['starting', 'running', 'recovering'].includes(mission.status)) continue
    pages.add('home')
    if (mission.mode === 'exploration') pages.add('exploration')
    if (mission.sceneId === 'learning') pages.add('learning')
    if (mission.sceneId === 'writing') pages.add('documents')
    if (mission.sceneId === 'development') pages.add('neural')
  }
  if (data.tasks.some(task => task.status === 'doing')) pages.add('tasks')
  if (data.operations.deliveries.some(delivery => delivery.status === 'doing')) pages.add('operations')
  if (sessions.some(session => session.running)) pages.add('chat')
  return [...pages]
}

export interface NavItem {
  page: Page
  /** 主入口或工具入口 */
  kind: 'primary' | 'tool'
}

/** 家与DSH引擎固定在前，其后工作区允许拖动排序。 */
export const primaryNav: NavItem[] = [
  { page: 'home', kind: 'primary' },
  { page: 'chat', kind: 'primary' },
  { page: 'neural', kind: 'primary' },
  { page: 'review', kind: 'primary' },
  { page: 'operations', kind: 'primary' },
  { page: 'documents', kind: 'primary' },
  { page: 'blender', kind: 'primary' },
  { page: 'drawing', kind: 'primary' },
  { page: 'learning', kind: 'primary' },
  { page: 'exploration', kind: 'primary' },
  { page: 'self-iteration', kind: 'primary' },
]

/** 工作工具：通过图标直接进入 */
export const toolNav: NavItem[] = [
  { page: 'knowledge', kind: 'tool' },
  { page: 'tasks', kind: 'tool' },
]

/** 个人指令台与指令台使用 control-shell，并关闭全局场景摘要栏。 */
export function isControlPage(page: Page): boolean {
  return page === 'home' || page === 'neural'
}

/** 右侧辅助栏只保留文档工坊的真实文件资源管理器。 */
export function showsDocumentExplorer(page: Page): boolean {
  return page === 'documents'
}
