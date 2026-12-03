import { call, native } from '@/lib/native'
import { fileName } from '@/model'


/**
 * 将状态数据导出为 JSON 文件。
 *
 * 原生环境下写入程序工作区的「工作台导出」目录并返回完整路径；
 * 网页环境下通过浏览器下载文件并返回文件名。
 *
 * @param data 待导出的数据，将被序列化为缩进 2 空格的 JSON
 * @param filename 目标文件名，原生环境下会去除 `.json` 后缀并追加唯一标识
 * @returns 原生环境返回 `程序工作区/工作台导出/...` 路径，网页环境返回原文件名
 */
export async function exportState(data: unknown, filename: string): Promise<string> {
  const content = JSON.stringify(data, null, 2)
  if (native) {
    const path = `工作台导出/${fileName(filename.replace(/\.json$/i, ''))}-${crypto.randomUUID()}.json`
    await call('write_document', { path, content })
    return `程序工作区/${path}`
  }
  const href = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.click()
  URL.revokeObjectURL(href)
  return filename
}
