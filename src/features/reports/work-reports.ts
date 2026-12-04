import type { AppData, Document } from '../../model/index.ts'
import { centerOf } from '../mission/agent-center.ts'
import { reportsToConsole } from '../mission/report-routing.ts'
import { programDirectory } from '../mission/program-workspace.ts'

export type ReportKind = 'daily' | 'weekly' | 'monthly'
export interface ReportSchedule { enabled: boolean; time: string; weekday: number; day: number; enabledAt?: string }
export interface ReportRecord { id: string; kind: ReportKind; period: string; start: string; end: string; createdAt: string; documentId: string; directory: string; automatic: boolean }
export interface WorkReports { schedules: Record<ReportKind, ReportSchedule>; records: ReportRecord[] }
export const reportTitles: Record<ReportKind, string> = { daily: '工作日报', weekly: '工作周报', monthly: '工作月报' }
export const emptyWorkReports = (): WorkReports => ({ schedules: {
  daily: { enabled: false, time: '18:00', weekday: 5, day: 1 },
  weekly: { enabled: false, time: '18:00', weekday: 1, day: 1 },
  monthly: { enabled: false, time: '18:00', weekday: 1, day: 1 },
}, records: [] })
const dayMs = 86400000, offset = 8 * 3600000
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10)
const localDate = (at: string) => new Date(Date.parse(at) + offset)

/** Fixed Asia/Shanghai calendar, half-open intervals; no machine timezone/DST dependency. */
export function reportPeriod(kind: ReportKind, at: string, previous = false) {
  const d = localDate(at)
  if (!Number.isFinite(d.getTime())) throw new Error('报告时间无效')
  let start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), end: number
  if (kind === 'weekly') start -= ((d.getUTCDay() + 6) % 7) * dayMs
  if (kind === 'monthly') start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
  if (previous) start = kind === 'monthly' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1) : start - (kind === 'weekly' ? 7 : 1) * dayMs
  const s = new Date(start)
  end = kind === 'monthly' ? Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1) : start + (kind === 'weekly' ? 7 : 1) * dayMs
  return { period: `${kind}:${isoDay(start)}`, start: new Date(start - offset).toISOString(), end: new Date(end - offset).toISOString() }
}

export function dueReport(data: AppData, kind: ReportKind, at: string) {
  const state = data.workReports || emptyWorkReports(), schedule = state.schedules[kind]
  if (!schedule.enabled) return undefined
  const d = localDate(at), [hour, minute] = schedule.time.split(':').map(Number)
  let due = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, minute)
  if (kind === 'weekly') due -= ((d.getUTCDay() + 7 - schedule.weekday % 7) % 7) * dayMs
  if (kind === 'monthly') due = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), schedule.day, hour, minute)
  if (due > d.getTime()) {
    if (kind === 'monthly') due = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, schedule.day, hour, minute)
    else due -= (kind === 'weekly' ? 7 : 1) * dayMs
  }
  const dueAt = new Date(due - offset).toISOString()
  if (schedule.enabledAt && Date.parse(dueAt) < Date.parse(schedule.enabledAt)) return undefined
  const range = reportPeriod(kind, dueAt, true)
  return state.records.some(r => r.kind === kind && r.period === range.period && r.automatic) ? undefined : { ...range, dueAt }
}

const line = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/^\s*#+\s*/, '')
export function makeReport(data: AppData, kind: ReportKind, at: string, automatic = false, id: string = crypto.randomUUID()): { record: ReportRecord; document: Document } | undefined {
  const range = automatic ? dueReport(data, kind, at) : reportPeriod(kind, at)
  if (!range) return undefined
  const within = (time: string) => Date.parse(time) >= Date.parse(range.start) && Date.parse(time) < Date.parse(range.end) && Date.parse(time) <= Date.parse(at)
  const missions = data.missions.filter(item => within(item.updatedAt))
  const tasks = data.tasks.filter(item => within(item.updatedAt))
  const documents = data.documents.filter(item => within(item.updatedAt) && !data.workReports?.records.some(record => record.documentId === item.id))
  const state = centerOf(data), receipts = state.receipts.filter(item => within(item.createdAt) && reportsToConsole(state, item))
  const title = `${reportTitles[kind]} · ${range.period.split(':')[1]}`
  const lines = [`# ${title}`, '', `生成时间：${at}`, `统计时区：Asia/Shanghai；区间：[${range.start}, ${range.end})。`, automatic ? '口径：最近一个已结束的完整周期。' : '口径：本周期截至生成时刻的记录。', '', '本报告依据当前保存的任务状态、更新时间、已上报回执和文档记录生成。任务状态为生成时的快照；未采集的历史、未上报对话及实际工作量不作推断。', '', '## 目标与验收', '']
  for (const mission of missions) lines.push(`- ${line(mission.title)} · ${mission.status} · 会话 ${mission.sessionId} · 核验 ${mission.verification?.status || '尚未核验'}${mission.verification?.summary ? `：${line(mission.verification.summary)}` : ''}`)
  if (!missions.length) lines.push('暂无区间内更新的目标记录。')
  lines.push('', '## 工作任务', '')
  for (const task of tasks) lines.push(`- ${line(task.title)} · ${task.status} · 更新 ${task.updatedAt}`)
  if (!tasks.length) lines.push('暂无区间内更新的任务记录。')
  lines.push('', '## 已上报回执', '')
  for (const receipt of receipts) lines.push(`- ${receipt.createdAt} · ${receipt.sessionId} · ${receipt.kind}：${line(receipt.summary)}`)
  if (!receipts.length) lines.push('暂无符合上报规则的回执。')
  lines.push('', '## 文档与后续关注', '')
  for (const doc of documents) lines.push(`- 文档：${line(doc.title)}${doc.exportedPath ? ` · ${line(doc.exportedPath)}` : ' · 尚未导出文件'}`)
  for (const mission of missions.filter(item => ['input','error','recovering'].includes(item.status))) lines.push(`- 需要处理：${line(mission.title)} · ${line(mission.lastError || '请查看原会话')}`)
  if (!documents.length && !missions.some(item => ['input','error','recovering'].includes(item.status))) lines.push('暂无已登记的新增文档或待处理目标。')
  return {
    record: { id, kind, ...range, createdAt: at, documentId: `report-${id}`, directory: `${programDirectory(data)}\\工作报告`, automatic },
    document: { id: `report-${id}`, title, body: lines.join('\n'), sceneId: data.sceneId, updatedAt: at },
  }
}

export function addReport(data: AppData, kind: ReportKind, at: string, automatic = false, id?: string): AppData {
  const result = makeReport(data, kind, at, automatic, id)
  if (!result) return data
  const reports = data.workReports || emptyWorkReports()
  return { ...data, documents: [result.document, ...data.documents], workReports: { ...reports, records: [result.record, ...reports.records] } }
}
export function validateWorkReports(value: unknown): WorkReports | undefined {
  if (value === undefined) return undefined
  const v = value as WorkReports
  if (!v || typeof v !== 'object' || Array.isArray(v) || !v.schedules || !Array.isArray(v.records)) throw new Error('工作报告配置损坏，原数据已保留')
  for (const kind of ['daily','weekly','monthly'] as const) {
    const s = v.schedules[kind]
    if (!s || typeof s.enabled !== 'boolean' || typeof s.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time) || !Number.isInteger(s.weekday) || s.weekday < 1 || s.weekday > 7 || !Number.isInteger(s.day) || s.day < 1 || s.day > 28 || s.enabledAt !== undefined && !Number.isFinite(Date.parse(s.enabledAt))) throw new Error('工作报告时间配置损坏，原数据已保留')
  }
  if (v.records.some(r => !r || !['daily','weekly','monthly'].includes(r.kind) || ['id','period','start','end','createdAt','documentId','directory'].some(key => typeof (r as unknown as Record<string, unknown>)[key] !== 'string') || typeof r.automatic !== 'boolean') || new Set(v.records.map(r => r.id)).size !== v.records.length) throw new Error('工作报告记录损坏，原数据已保留')
  if (v.records.some(r => !/^[a-zA-Z0-9_-]{1,100}$/.test(r.id) || ![r.start,r.end,r.createdAt].every(time => Number.isFinite(Date.parse(time))) || Date.parse(r.start) >= Date.parse(r.end) || !/^(daily|weekly|monthly):\d{4}-\d{2}-\d{2}$/.test(r.period) || r.period.split(':')[0] !== r.kind || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(r.directory) || r.directory.split(/[\\/]/).includes('..'))) throw new Error('工作报告路径或周期损坏，原数据已保留')
  return v
}
