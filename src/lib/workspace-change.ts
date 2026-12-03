/**
 * 判断工作区状态相比上一次是否发生了变更。
 *
 * 仅做浅层比较：先判断引用是否相同，再逐个比较顶层字段的自有属性与值。
 * 嵌套改动必须由所属字段整体替换才能被识别；此处不做深度序列化，
 * 以保持高频调用路径的性能。
 *
 * @template T 工作区状态对象类型
 * @param previous 上一次的工作区状态
 * @param next 当前的工作区状态
 * @returns 存在变更时返回 true，否则返回 false
 */
export function hasWorkspaceChange<T extends object>(previous: T, next: T): boolean {
  if (previous === next) return false
  const keys = Object.keys(previous) as (keyof T)[]
  return keys.length !== Object.keys(next).length ||
    keys.some(key => !Object.hasOwn(next, key) || !Object.is(previous[key], next[key]))
}
