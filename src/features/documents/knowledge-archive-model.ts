export const archiveCategories = [
  { id: 'law', title: '法律法规', description: '法规、政策、标准与合规参考', color: '#9b886b', words: /法律|法规|条例|司法|法条|民法|刑法|合规|law\b|regulation/i },
  { id: 'research', title: '论文研究', description: '论文、文献、实验与研究材料', color: '#728ea1', words: /论文|文献|学术|研究报告|实验|arxiv|paper\b|abstract\b|doi\b/i },
  { id: 'enterprise', title: '企业资料', description: '企业、经营、流程与行业资料', color: '#7e9680', words: /企业|公司|经营|商业|财报|合同|供应链|组织架构|business|corporate/i },
  { id: 'design', title: '设计资料', description: '方案、设计参考与创作素材', color: '#a08397', words: /设计|原型|交互|视觉|建筑|配色|素材|design|figma/i },
  { id: 'reference', title: '日常收藏', description: '教程、方法与值得留下的资料', color: '#a39573', words: /教程|指南|手册|方法|笔记|guide|tutorial|readme/i },
  { id: 'inbox', title: '待整理', description: '暂时无法判断主题的资料', color: '#8a8b90', words: /$^/ },
] as const
export type ArchiveCategory = typeof archiveCategories[number]['id']
export interface ArchiveRecord {
  id: string
  name: string
  relativePath: string
  size: number
  mime: string
  modifiedAt: number
  importedAt: string
  category: ArchiveCategory
  automaticCategory: ArchiveCategory
  manualCategory: boolean
  text: string
  textStatus: 'indexed' | 'unsupported' | 'too-large' | 'unreadable'
}
export const MAX_ARCHIVE_FILE = 16 * 1024 * 1024
export const MAX_INDEX_TEXT = 2 * 1024 * 1024
export const archiveTextFile = (name: string) => /\.(md|markdown|txt|csv|tsv|json|ya?ml|xml|html?|log|srt|tex|rst)$/i.test(name)
export function classifyArchive(name: string, path: string, text: string): ArchiveCategory {
  const title = `${name} ${path}`
  const scores = archiveCategories.slice(0, -1).map(category => ({ id: category.id, score: Number(category.words.test(title)) * 3 + Number(category.words.test(text.slice(0, 12000))) }))
  const max = Math.max(...scores.map(item => item.score))
  const best = scores.filter(item => item.score === max)
  return max > 0 && best.length === 1 ? best[0].id : 'inbox'
}
export function mergeArchiveRecord(previous: ArchiveRecord | undefined, next: ArchiveRecord): ArchiveRecord {
  return previous ? { ...next, importedAt: previous.importedAt, category: previous.manualCategory ? previous.category : next.automaticCategory, manualCategory: previous.manualCategory } : next
}
export function archiveMatches(record: ArchiveRecord, query: string): boolean {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const haystack = [record.name, record.relativePath, record.text, archiveCategories.find(item => item.id === record.category)?.title].join('\n').toLocaleLowerCase()
  return terms.every(term => haystack.includes(term))
}
export function validateArchiveRecord(value: unknown): value is ArchiveRecord {
  if (!value || typeof value !== 'object') return false
  const r = value as ArchiveRecord
  return typeof r.id === 'string' && /^[a-f0-9]{64}$/.test(r.id) && typeof r.name === 'string' && typeof r.relativePath === 'string' && Number.isFinite(r.size) && r.size >= 0 && r.size <= MAX_ARCHIVE_FILE && Number.isFinite(r.modifiedAt) && typeof r.mime === 'string' && typeof r.importedAt === 'string' && !Number.isNaN(Date.parse(r.importedAt)) && archiveCategories.some(c => c.id === r.category) && archiveCategories.some(c => c.id === r.automaticCategory) && typeof r.manualCategory === 'boolean' && typeof r.text === 'string' && r.text.length <= MAX_INDEX_TEXT && ['indexed', 'unsupported', 'too-large', 'unreadable'].includes(r.textStatus)
}
export async function indexArchiveFile(file: File, relativePath = file.name): Promise<{ record: ArchiveRecord; bytes: Uint8Array }> {
  if (file.size > MAX_ARCHIVE_FILE) throw new Error('单个文件最多支持 16 MB，请保留原件并分批整理')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  let text = '', textStatus: ArchiveRecord['textStatus'] = 'unsupported'
  if (archiveTextFile(file.name)) {
    if (bytes.byteLength > MAX_INDEX_TEXT) textStatus = 'too-large'
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); textStatus = 'indexed' }
      catch { textStatus = 'unreadable' }
    }
  }
  const category = classifyArchive(file.name, relativePath, text)
  return { bytes, record: { id, name: file.name, relativePath, size: bytes.byteLength, mime: file.type || 'application/octet-stream', modifiedAt: file.lastModified, importedAt: new Date().toISOString(), category, automaticCategory: category, manualCategory: false, text, textStatus } }
}
