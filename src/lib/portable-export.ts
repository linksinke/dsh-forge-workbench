import { call, native } from '@/lib/native'
import { fileName } from '@/model'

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
