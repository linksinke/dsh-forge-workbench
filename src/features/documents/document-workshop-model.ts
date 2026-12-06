import type { Document } from '../../model/index.ts'
import { emptyDrawing, renderDrawing, validateDrawing, type Drawing } from '../../../integrations/creative-mcp/drawing.mjs'
import { documentRevision } from './document-library-model.ts'

export interface DocumentVersionContent {
  title: string
  body: string
  drawing: Drawing
  rationale: string
  changeNote: string
  feedback: string
  nextStep: string
  sourceReferences: string
}
export interface DocumentVersion extends DocumentVersionContent {
  id: string
  version: number
  parentVersion: number | null
  createdAt: string
  sha256: string
}
export interface DocumentWorkshop {
  schemaVersion: 1
  drawing: Drawing
  rationale: string
  changeNote: string
  feedback: string
  nextStep: string
  sourceReferences: string
  restoredFrom?: number
  versions: DocumentVersion[]
}
export type WorkshopDocument = Document & { workshop?: DocumentWorkshop }
export const DOCUMENT_VERSION_LIMIT = 200
// Native AppData is limited to 8 MiB. Keep inline history bounded and reserve room for other assets.
export const DOCUMENT_HISTORY_BYTES = 2 * 1024 * 1024
export const DOCUMENT_STATE_BYTES = 7 * 1024 * 1024
export function assertDocumentStateBudget(state: unknown) {
  if (new TextEncoder().encode(JSON.stringify(state)).byteLength > DOCUMENT_STATE_BYTES) throw new Error('版本操作会使应用状态接近容量上限，已取消；请先导出版本档案或拆分文档，现有内容未删除')
}

export function workshopOf(document: WorkshopDocument): DocumentWorkshop {
  return document.workshop || { schemaVersion: 1, drawing: emptyDrawing(), rationale: '', changeNote: '', feedback: '', nextStep: '', sourceReferences: '', versions: [] }
}
export function versionContent(document: WorkshopDocument): DocumentVersionContent {
  const { drawing, rationale, changeNote, feedback, nextStep, sourceReferences } = workshopOf(document)
  return structuredClone({ title: document.title, body: document.body, drawing, rationale, changeNote, feedback, nextStep, sourceReferences })
}
export function contentFingerprint(content: DocumentVersionContent) { return documentRevision(JSON.stringify(content)) }
export async function prepareDocumentVersion(document: WorkshopDocument, id: string, createdAt: string): Promise<DocumentVersion> {
  const content = versionContent(document)
  renderDrawing(content.drawing)
  if (content.title.length > 10000 || content.body.length > 2 * 1024 * 1024 || [content.rationale, content.changeNote, content.feedback, content.nextStep, content.sourceReferences].some(value => value.length > 20000)) throw new Error('当前图文或理念超过单个版本大小上限，请拆分文档；草稿已保留')
  const sha256 = await contentFingerprint(content)
  const versions = workshopOf(document).versions
  return { ...content, id, version: (versions.at(-1)?.version || 0) + 1, parentVersion: workshopOf(document).restoredFrom ?? versions.at(-1)?.version ?? null, createdAt, sha256 }
}
/** Attach the captured snapshot to the latest draft, preserving edits made while hashing. */
export function appendDocumentVersion(document: WorkshopDocument, snapshot: DocumentVersion, expectedHead: string | undefined): WorkshopDocument {
  const workshop = workshopOf(document)
  if (workshop.versions.at(-1)?.id !== expectedHead) throw new Error('版本已变化，请重新保存版本')
  if (snapshot.version !== workshop.versions.length + 1 || workshop.versions.some(item => item.id === snapshot.id)) throw new Error('版本编号或标识冲突')
  if (workshop.versions.at(-1)?.sha256 === snapshot.sha256) return document
  const versions = [...workshop.versions, structuredClone(snapshot)]
  if (versions.length > DOCUMENT_VERSION_LIMIT || new TextEncoder().encode(JSON.stringify(versions)).byteLength > DOCUMENT_HISTORY_BYTES) throw new Error('版本历史已到保留上限，请先导出版本档案；历史未被删除')
  return { ...document, workshop: { ...workshop, restoredFrom: undefined, versions } }
}
export async function verifyDocumentVersion(snapshot: DocumentVersion) {
  const { title, body, drawing, rationale, changeNote, feedback, nextStep, sourceReferences } = snapshot
  validateDrawing(drawing)
  if (await contentFingerprint({ title, body, drawing, rationale, changeNote, feedback, nextStep, sourceReferences }) !== snapshot.sha256) throw new Error('版本摘要不一致，已阻止恢复，请核对版本档案')
}
export async function restoredDocumentDraft(document: WorkshopDocument, version: number): Promise<WorkshopDocument> {
  const workshop = workshopOf(document)
  const snapshot = workshop.versions.find(item => item.version === version)
  if (!snapshot) throw new Error('版本不存在')
  await verifyDocumentVersion(snapshot)
  return { ...document, title: snapshot.title, body: snapshot.body, workshop: { ...workshop, drawing: structuredClone(snapshot.drawing), rationale: snapshot.rationale, changeNote: `从 v${version} 恢复为新草稿`, feedback: snapshot.feedback, nextStep: snapshot.nextStep, sourceReferences: snapshot.sourceReferences, restoredFrom: version } }
}
export function documentOutline(body: string) {
  let fence = ''
  return body.split('\n').flatMap((line, index) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (marker) { if (!fence) fence = marker[1][0]; else if (marker[1][0] === fence) fence = ''; return [] }
    if (fence) return []
    const match = /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line)
    return match ? [{ level: match[1].length, title: match[2], line: index + 1 }] : []
  })
}

/** Validation hook for AppData hydration. Legacy documents have no workshop. */
export function validDocumentWorkshop(value: unknown): value is DocumentWorkshop {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  const text = (v: unknown, maximum: number) => typeof v === 'string' && v.length <= maximum
  const metadata = (v: Record<string, unknown>) => ['rationale', 'changeNote', 'feedback', 'nextStep', 'sourceReferences'].every(key => text(v[key], 20000))
  try {
    if (item.schemaVersion !== 1 || !metadata(item) || !Array.isArray(item.versions) || item.versions.length > DOCUMENT_VERSION_LIMIT) return false
    validateDrawing(item.drawing)
    const ids = new Set<string>()
    for (const [index, unknownVersion] of item.versions.entries()) {
      if (!unknownVersion || typeof unknownVersion !== 'object') return false
      const v = unknownVersion as Record<string, unknown>
      if (!text(v.id, 200) || !v.id || ids.has(v.id as string) || v.version !== index + 1 || !(v.parentVersion === null || Number.isInteger(v.parentVersion) && Number(v.parentVersion) > 0 && Number(v.parentVersion) < Number(v.version)) || !text(v.createdAt, 100) || !Number.isFinite(Date.parse(v.createdAt as string)) || !text(v.sha256, 64) || !/^[a-f0-9]{64}$/.test(v.sha256 as string) || !text(v.title, 10000) || !text(v.body, 2 * 1024 * 1024) || !metadata(v)) return false
      validateDrawing(v.drawing)
      ids.add(v.id as string)
    }
    return (item.restoredFrom === undefined || item.versions.some(v => v.version === item.restoredFrom)) && new TextEncoder().encode(JSON.stringify(item.versions)).byteLength <= DOCUMENT_HISTORY_BYTES
  } catch { return false }
}
