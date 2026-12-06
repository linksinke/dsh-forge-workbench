import { call, native } from '@/lib/native'
import { emptyDrawing, renderDrawing, type Drawing } from '../../../integrations/creative-mcp/drawing.mjs'

export type CreativeKind = 'blender' | 'drawing'
export type CreativeMode = Drawing['mode'] | 'agent'
export interface Recipe { shape: 'box' | 'cylinder'; width: number; depth: number; height: number; bevel: number; color: string }
export interface AgentDraft { prompt: string }
export const defaultRecipe: Recipe = { shape: 'box', width: 2, depth: 1.4, height: 1, bevel: .08, color: '#36a9c9' }
export interface VersionArtifact { name: string; bytes: number; sha256: string }
export interface VersionPreview { mime: string; data: string }
export interface Version {
  id: string; sourceHash: string; createdAt: string; source?: Drawing | Recipe | AgentDraft; svg?: string
  artifacts?: VersionArtifact[]; preview?: VersionPreview
}
export interface Work {
  id: string; title: string; kind: CreativeKind; mode?: CreativeMode; workspace: string; revision: number; updatedAt: string
  draft: Drawing | Recipe | AgentDraft; versions: Version[]; jobs: { id: string; recipe: Recipe }[]; sessionId: string
  receipts?: Record<string, { hash: string; result: unknown }>
}
export const isAgentWork = (work?: Work) => Boolean(work && work.kind === 'blender' && work.mode === 'agent')
export const workModeLabel = (mode?: CreativeMode) => mode === 'agent' ? 'Agent' : mode ? ({ canvas: '对象画布', svg: 'SVG', mermaid: '结构图' } as Record<string, string>)[mode] || 'Blender' : 'Blender'
export interface Job { id: string; state: string; stage: string; workspace: string; output?: string; recipe: Recipe; cancelRequested?: boolean; reason?: string; artifacts?: { name: string; bytes: number; sha256: string }[] }
export const jobStates: Record<string, string> = { accepted: '已受理', running: '生成中', verifying: '核验中', completed: '已生成，待审稿', cancelled: '已停止', timed_out: '超时停止', failed: '失败', uncertain: '结果待核对' }
export const isActiveJob = (job: Job) => ['accepted', 'running', 'verifying'].includes(job.state)
export const requestId = () => crypto.randomUUID()
export function creativeMessage(error: unknown) {
  const text = String(error)
  const known: Record<string, string> = { REVISION_CONFLICT: '作品已在其他窗口更新；本地草稿已保留，请重新载入或另存。', WORK_BUSY: '另一个窗口正在保存，请稍后重试原操作。', SOURCE_CHANGED: '源稿已被外部修改，请核对版本。', ABILITY_DISABLED: 'Blender执行开关已关闭，请到设置开启。', EXECUTOR_BUSY: '建模执行器正忙，请查看原任务后再生成。', WORK_NOT_FOUND: '原作品暂不可用，请核对工作目录。', REQUEST_CONFLICT: '请求标识已有不同内容，请核对原操作。', OUTPUT_EXISTS: '目标已存在，已保留原文件。', CATALOG_FAILED: '作品保存或读取未完成，请保留草稿并重试。', PREVIEW_CHANGED: '预览已被外部修改，请核对实际产物。', SCOPE_DENIED: '作业不属于当前工作区。', BLENDER_NOT_CONFIGURED: '请先配置Blender程序位置。' }
  return Object.entries(known).find(([key]) => text.includes(key))?.[1] || text.replace(/^Error: /, '')
}
const digest = async (value: unknown) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))))).map(x => x.toString(16).padStart(2, '0')).join('')
let browserDb: Promise<IDBDatabase> | undefined
function database() {
  return browserDb ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('dsh-forge-creative-preview-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('works', { keyPath: 'key' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function previewAction<T>(directory: string, action: string, input: Record<string, unknown>, request?: string): Promise<T> {
  const db = await database(), payloadHash = await digest({ action, input })
  const writing = ['create', 'save', 'commit', 'link', 'session', 'export'].includes(action)
  const before = action === 'commit' ? await new Promise<Work>((resolve, reject) => {
    const tx = db.transaction('works', 'readonly'), read = tx.objectStore('works').get(`${directory}:${input.workId}`)
    read.onsuccess = () => read.result ? resolve(read.result.work) : reject(new Error('WORK_NOT_FOUND'))
    read.onerror = () => reject(read.error)
  }) : undefined
  const versionHash = before ? await digest(before.draft) : ''
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('works', writing ? 'readwrite' : 'readonly'), store = tx.objectStore('works')
    let result: unknown, failure: unknown
    tx.oncomplete = () => resolve(result as T)
    tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error('保存失败，草稿已保留'))
    const run = store.getAll()
    run.onsuccess = () => {
      try {
        const records = (run.result as { key: string; work: Work }[]).filter(row => row.work.workspace === directory)
        const id = input.workId as string
        let work = records.find(row => row.work.id === id)?.work
        if (action === 'list') { const items = records.map(row => row.work).filter(w => !input.kind || w.kind === input.kind).filter(w => !input.after || w.id > String(input.after)).sort((a, b) => a.id.localeCompare(b.id)); result = { items: items.slice(0, 50), next: items.length > 50 ? items[49].id : null }; return }
        if (action === 'create') {
          const newId = `w-${request}`
          const old = records.find(row => row.work.id === newId)?.work
          if (old) { if (old.receipts?.creation?.hash !== payloadHash) throw new Error('REQUEST_CONFLICT'); result = old; return }
          if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 120) throw new Error('作品名称需为1–120字')
          work = { id: newId, title: input.title.trim(), kind: input.kind as CreativeKind, mode: input.mode as CreativeMode, workspace: directory, revision: 0, updatedAt: new Date().toISOString(), draft: input.kind === 'drawing' ? emptyDrawing(input.mode as Drawing['mode']) : input.mode === 'agent' ? { prompt: '' } : { ...defaultRecipe }, versions: [], jobs: [], sessionId: '', receipts: {} }
          work.receipts = { creation: { hash: payloadHash, result: null } }
          store.add({ key: `${directory}:${newId}`, work }); result = work; return
        }
        if (!work) throw new Error('WORK_NOT_FOUND')
        if (action === 'get') { result = work; return }
        if (action === 'version') { result = work.versions.find(v => v.id === input.versionId); if (!result) throw new Error('版本不存在'); return }
        if (action === 'request') { result = work.receipts?.[String(input.requestId)]?.result || null; return }
        const old = work.receipts?.[request!]
        if (old) { if (old.hash !== payloadHash) throw new Error('REQUEST_CONFLICT'); result = old.result; return }
        if (work.revision !== input.expectedRevision) throw new Error('REVISION_CONFLICT')
        if (action === 'save') work.draft = input.draft as Drawing | Recipe
        if (action === 'commit') {
          if (JSON.stringify(work.draft) !== JSON.stringify(before?.draft)) throw new Error('REVISION_CONFLICT')
          const source = work.draft, svg = work.kind === 'drawing' ? renderDrawing(source as Drawing) : undefined
          const version = { id: `v-${request}`, source, svg, sourceHash: versionHash, createdAt: new Date().toISOString() }
          work.versions.push(version); result = { versionId: version.id }
        }
        if (action === 'session') work.sessionId = String(input.sessionId)
        if (action === 'link') { if (work.jobs.some(j => j.id === input.jobId)) throw new Error('REQUEST_CONFLICT'); work.jobs.push({ id: String(input.jobId), recipe: input.recipe as Recipe }) }
        work.revision++; work.updatedAt = new Date().toISOString()
        result = { ...(result as object || {}), revision: work.revision, saved: true }
        work.receipts = { ...work.receipts, [request!]: { hash: payloadHash, result } }
        store.put({ key: `${directory}:${work.id}`, work })
      } catch (error) { failure = error; tx.abort() }
    }
  })
}
export async function catalog<T>(directory: string, action: string, input: Record<string, unknown> = {}, request?: string): Promise<T> {
  if (native) {
    try { return await call<T>('creative_workspace', { action, input, requestId: request, expectedDirectory: directory }) }
    catch (error) {
      if (request && input.workId && ['save', 'commit', 'session', 'link', 'export'].includes(action)) {
        const receipt = await call<T | null>('creative_workspace', { action: 'request', input: { workId: input.workId, requestId: request }, expectedDirectory: directory }).catch(() => null)
        if (receipt) return receipt
      }
      throw error
    }
  }
  return previewAction<T>(directory, action, input, request)
}
export function downloadFile(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export async function pngOf(svg: string, width: number, height: number) {
  if (width > 8192 || height > 8192 || width * height > 32000000) throw new Error('导出像素超限，请缩小画布')
  return new Promise<Blob>((resolve, reject) => {
    const image = new Image(), url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
    const timer = setTimeout(() => { URL.revokeObjectURL(url); reject(new Error('导出超时，源稿已保留')) }, 30000)
    const done = () => { clearTimeout(timer); URL.revokeObjectURL(url) }
    image.onload = () => { try { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; canvas.getContext('2d')!.drawImage(image, 0, 0, width, height); canvas.toBlob(blob => { done(); blob ? resolve(blob) : reject(new Error('PNG导出失败')) }, 'image/png') } catch (error) { done(); reject(error) } }
    image.onerror = () => { done(); reject(new Error('SVG不能渲染为PNG，请核对源稿')) }
    image.src = url
  })
}
