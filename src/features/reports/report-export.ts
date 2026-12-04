import type { AppData } from '../../model/index.ts'
import type { ReportRecord } from './work-reports.ts'


/**
 * 将工作台报告文档导出为 Markdown 文件，并回写导出路径与修订号。
 *
 * 文件已存在时只做内容一致性校验；内容不同则抛错，保留原文件与文档不做覆盖。
 * 导出信息仅在文档正文未变化时写入记录。
 *
 * @param data 当前应用数据，用于定位待导出的报告文档
 * @param record 报告记录，提供文件标识、类型与目标目录
 * @param driver 存储驱动，提供读取、写入与数据持久化能力
 * @returns 导出文件的完整路径
 * @throws 报告文档不存在、文件标识非法或同名文件内容已改变时抛出异常
 */
export async function exportWorkReport(data: AppData, record: ReportRecord, driver: {
  read: (path: string) => Promise<{ content: string; revision: string }>
  write: (path: string, content: string) => Promise<{ revision: string }>
  persist: (change: (data: AppData) => AppData) => Promise<void>
}) {
  const document = data.documents.find(item => item.id === record.documentId)
  if (!document) throw new Error('报告文档已不存在，不能导出')
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(record.id)) throw new Error('报告文件标识无效')
  const path = `${record.directory}\\${record.kind}-${record.id}.md`
  let saved: { content?: string; revision: string }
  try { saved = await driver.read(path) }
  catch { saved = await driver.write(path, document.body) }
  if (saved.content !== undefined && saved.content !== document.body) throw new Error('同名报告文件内容已改变，保留文件及工作台文档，请另行核对')
  await driver.persist(state => ({ ...state, documents: state.documents.map(item => item.id === document.id && item.body === document.body ? { ...item, exportedPath: path, sourceRoot: record.directory, exportedRevision: saved.revision } : item) }))
  return path
}
