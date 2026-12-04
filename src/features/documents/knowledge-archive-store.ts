import { call, native } from '@/lib/native'
import { indexArchiveFile, mergeArchiveRecord, validateArchiveRecord, type ArchiveCategory, type ArchiveRecord } from './knowledge-archive-model'

// Owner: knowledge archive; v1 durable originals + metadata. Never treated as a cache.
// Browser preview is origin-local; desktop uses the portable data/workspace roots.
const DB_NAME = 'dsh-forge-knowledge-assets-v1'
let connection: Promise<IDBDatabase> | undefined
function database(): Promise<IDBDatabase> {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' })
      const catalogue = db.createObjectStore('catalogue', { keyPath: 'id' })
      const cursor = request.transaction!.objectStore('assets').openCursor()
      cursor.onsuccess = () => { const entry = cursor.result; if (entry) { catalogue.put(entry.value.record); entry.continue() } }
    }
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); connection = undefined }; resolve(request.result) }
    request.onerror = () => { connection = undefined; reject(new Error('无法打开知识档案，已有文件未被改动')) }
    request.onblocked = () => { connection = undefined; reject(new Error('请关闭其他旧版知识档案页面后重试')) }
  })
  return connection
}
interface Asset { id: string; record: ArchiveRecord; blob: Blob }
async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, done: (value: T) => void) => void, target = 'assets'): Promise<T> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['assets', 'catalogue'], mode)
    let result: T
    tx.oncomplete = () => resolve(result)
    tx.onerror = tx.onabort = () => reject(new Error('知识档案保存或读取失败，请检查存储空间后重试'))
    try { action(tx.objectStore(target), value => { result = value }) } catch (error) { tx.abort(); reject(error) }
  })
}
export async function listArchive(): Promise<ArchiveRecord[]> {
  const records = native ? await call<unknown[]>('knowledge_archive', { action: 'list' }) : await transaction<unknown[]>('readonly', (store, done) => { const request = store.getAll(); request.onsuccess = () => done(request.result) }, 'catalogue')
  if (!Array.isArray(records) || !records.every(validateArchiveRecord)) throw new Error('档案目录格式异常，请保留原件和档案数据后检查；未清空资料')
  return records.sort((a, b) => b.importedAt.localeCompare(a.importedAt))
}
export async function saveArchiveFile(file: File, relativePath?: string): Promise<ArchiveRecord> {
  const { record, bytes } = await indexArchiveFile(file, relativePath)
  if (native) return call<ArchiveRecord>('knowledge_archive', { action: 'import', record, bytes: Array.from(bytes) })
  return transaction<ArchiveRecord>('readwrite', (store, done) => {
    const request = store.get(record.id)
    request.onsuccess = () => {
      const previous = request.result as Asset | undefined
      if (previous && !validateArchiveRecord(previous.record)) { store.transaction.abort(); return }
      const next = mergeArchiveRecord(previous?.record, record)
      store.put({ id: record.id, record: next, blob: previous?.blob || new Blob([bytes.buffer as ArrayBuffer]) } satisfies Asset)
      store.transaction.objectStore('catalogue').put(next)
      done(next)
    }
  })
}
export async function setArchiveCategory(id: string, category: ArchiveCategory | 'auto'): Promise<void> {
  if (native) { await call('knowledge_archive', { action: 'category', id, category }); return }
  await transaction<void>('readwrite', (store, done) => {
    const request = store.get(id)
    request.onsuccess = () => {
      const asset = request.result as Asset | undefined
      if (!asset || !validateArchiveRecord(asset.record)) { store.transaction.abort(); return }
      asset.record = { ...asset.record, manualCategory: category !== 'auto', category: category === 'auto' ? asset.record.automaticCategory : category }
      store.put(asset); store.transaction.objectStore('catalogue').put(asset.record); done(undefined)
    }
  })
}
export async function archiveBlob(id: string): Promise<Blob> {
  const blob = native ? new Blob([new Uint8Array(await call<number[]>('knowledge_archive', { action: 'read', id }))]) : await transaction<Blob>('readonly', (store, done) => { const request = store.get(id); request.onsuccess = () => { const asset = request.result as Asset | undefined; if (!asset?.blob || !validateArchiveRecord(asset.record)) store.transaction.abort(); else done(asset.blob) } })
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') !== id) throw new Error('原件完整性校验失败，请保留档案后检查备份')
  return blob
}
