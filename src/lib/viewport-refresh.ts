export type ViewportTarget = 'main' | 'engine' | 'bilibili' | 'ai-site'
export const viewDataRefreshEvent = 'forge:refresh-view-data'
export const engineRefreshEvent = 'forge:refresh-conversation'
export const bilibiliRefreshEvent = 'forge:refresh-bilibili'

/** 刷新只读取持久化状态；读取期间发生的新编辑优先，不能被旧快照覆盖。 */
export async function refreshSnapshot<T, S>(options: {
  flush: () => Promise<boolean>
  current: () => T
  load: () => Promise<S>
  apply: (snapshot: S) => void
}) {
  if (!await options.flush()) throw new Error('当前修改尚未保存，已保留编辑内容，请先解决保存错误。')
  const baseline = options.current()
  const snapshot = await options.load()
  if (options.current() !== baseline) throw new Error('刷新期间有新的编辑，已保留当前内容，请稍后重试刷新。')
  options.apply(snapshot)
}

export async function refreshViewport(target: ViewportTarget, services: {
  readWorkspace: () => Promise<void>
  readEngine: () => Promise<void>
  publish: (event: string) => void
}) {
  if (target === 'engine') { services.publish(engineRefreshEvent); return }
  if (target === 'bilibili') { services.publish(bilibiliRefreshEvent); return }
  if (target === 'ai-site') { services.publish('forge:refresh-ai-site'); return }
  await services.readWorkspace()
  await services.readEngine()
  services.publish(viewDataRefreshEvent)
}

export function isRefreshKey(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) {
  return !event.altKey && (event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r'))
}
