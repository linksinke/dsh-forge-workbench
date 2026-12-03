export type ViewportTarget = 'main' | 'engine' | 'bilibili' | 'ai-site'
export const viewDataRefreshEvent = 'forge:refresh-view-data'
export const engineRefreshEvent = 'forge:refresh-conversation'
export const bilibiliRefreshEvent = 'forge:refresh-bilibili'


/**
 * 以持久化快照刷新内存状态，并保证刷新期间产生的新编辑不会被旧快照覆盖。
 *
 * 先写入当前未保存的修改，再记录基线并读取快照；应用前比对当前值是否仍等于基线，
 * 若期间发生编辑则丢弃快照并抛出错误，保留用户内容。
 *
 * @param options 刷新所需的回调集合。
 * @param options.flush 保存当前未提交的修改，返回是否保存成功。
 * @param options.current 读取用于检测并发编辑的当前状态标识。
 * @param options.load 从持久化来源读取最新快照。
 * @param options.apply 将读取到的快照应用到内存状态。
 * @returns 快照应用完成后结束的 Promise；保存失败或期间发生编辑时以错误结束。
 */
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


/**
 * 按目标视图执行刷新：engine、bilibili、ai-site 仅发布对应的刷新事件；
 * main 则先重新读取工作区与引擎数据，再发布视图数据刷新事件。
 *
 * @param target 刷新目标视图，'main' 走完整重读流程，其余仅发布对应的刷新事件。
 * @param services 刷新过程中依赖的应用服务。
 * @param services.readWorkspace 重新读取工作区持久化数据。
 * @param services.readEngine 重新读取引擎数据。
 * @param services.publish 向视图发布刷新事件。
 * @returns 刷新完成后结束的 Promise。
 */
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


/**
 * 判断键盘事件是否为刷新快捷键（F5 或 Ctrl/Cmd+R），带 Alt 修饰键时不视为刷新。
 *
 * @param event 待判断的键盘事件，仅需提供 key 与 ctrlKey/metaKey/altKey。
 * @returns 命中刷新快捷键返回 true，否则返回 false。
 */
export function isRefreshKey(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) {
  return !event.altKey && (event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r'))
}
