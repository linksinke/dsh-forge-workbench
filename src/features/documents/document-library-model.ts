import type { AppData, Document } from '../../model/index.ts'

export interface FileEntry { name: string; path: string; directory: boolean; size: number; modifiedAt: number }
export interface DirectoryListing { directory: string | null; parent: string | null; entries: FileEntry[]; total: number; skipped: number; nextOffset: number | null }
export interface ReadFile { content: string; revision: string }
export function isTextFile(path: string) { return /\.(md|markdown|mmd|txt|json|csv|tsv|ya?ml|html?|css|scss|tsx?|jsx?|mjs|cjs|py|rs|toml|log|srt|vtt|xml|svg|ini|conf|sh|ps1|sql)$/i.test(path) }
export function isMarkdownFile(path?: string) { return !path || /\.(md|markdown)$/i.test(path) }
export function filePathKey(path: string) {
  // Windows 路径忽略大小写；POSIX 文件名保持大小写。
  return /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path
}
export function appendFileEntries(previous: FileEntry[], next: FileEntry[]) {
  const known = new Set(previous.map(file => filePathKey(file.path)))
  return [...previous, ...next.filter(file => { const key = filePathKey(file.path); if (known.has(key)) return false; known.add(key); return true })]
}
/** 刷新已加载的页数，保留滚动深度；切换目录后停止后续请求。 */
export async function reloadDirectoryEntries(read: (directory: string | null, kind: 'directories' | 'files', offset?: number) => Promise<DirectoryListing>, directory: string | null, kind: 'directories' | 'files', retainCount: number, active = () => true) {
  let listing = await read(directory, kind, 0)
  let offset = 0
  while (active() && listing.nextOffset != null && listing.entries.length < Math.max(1, retainCount)) {
    if (listing.nextOffset <= offset) throw new Error('目录列表分页位置未前进，请重新读取目录')
    offset = listing.nextOffset
    const next = await read(directory, kind, offset)
    listing = { ...next, entries: appendFileEntries(listing.entries, next.entries) }
  }
  return listing
}
export async function documentRevision(content: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}
export function importedDocument(state: AppData, file: FileEntry, source: ReadFile, root: string, id: string, expected?: Document): AppData {
  const existing = state.documents.find(document => document.exportedPath && filePathKey(document.exportedPath) === filePathKey(file.path))
  // 异步磁盘读取期间继续编辑时，原草稿优先。
  if (existing && (!expected || existing.body !== expected.body || existing.exportedRevision !== expected.exportedRevision || existing.title !== expected.title)) return state
  const document: Document = { ...existing, id: existing?.id || id, title: existing?.title || file.name, body: source.content, sceneId: existing?.sceneId || state.sceneId, updatedAt: new Date(file.modifiedAt || Date.now()).toISOString(), exportedPath: file.path, exportedRevision: source.revision, sourceRoot: root }
  return { ...state, documents: [document, ...state.documents.filter(value => value.id !== document.id)] }
}
