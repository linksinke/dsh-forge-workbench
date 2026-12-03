/** Compare immutable fields before derived identities/notifications allocate.
 * Nested edits must replace their owning field. A no-op must not discard a
 * previously pending save; do not deep-serialize on this hot path.
 */
export function hasWorkspaceChange<T extends object>(previous: T, next: T): boolean {
  if (previous === next) return false
  const keys = Object.keys(previous) as (keyof T)[]
  return keys.length !== Object.keys(next).length ||
    keys.some(key => !Object.hasOwn(next, key) || !Object.is(previous[key], next[key]))
}
