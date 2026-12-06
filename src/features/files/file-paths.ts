/** One level up from an absolute directory; drive, UNC and relative inputs stay put when no parent exists. */
export function parentDirectory(path: string) {
  if (/^[a-zA-Z]:[\\/]?$/.test(path)) return path
  if (path === '/' || path === '\\') return path
  const value = path.replace(/[\\/]+$/, '')
  const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'))
  if (index <= 0) return value.startsWith('/') ? '/' : value.startsWith('\\') ? '\\' : value
  const parent = value.slice(0, index)
  return /^[a-zA-Z]:$/.test(parent) ? `${parent}\\` : parent || value
}
