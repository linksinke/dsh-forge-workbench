import type { AppData } from '../../model/index.ts'
import { emptyWorkReports, makeReport, reportPeriod, validateWorkReports, type ReportKind } from '../reports/work-reports.ts'
import { programDirectory } from '../mission/program-workspace.ts'

export interface PresetReceipt { state: 'pending' | 'installed'; engineId?: string }
export interface FactoryLedger { schemaVersion: 1; entries: Record<string, PresetReceipt> }
export interface FactoryContext { bundle: string; mcp: Record<string, Record<string, unknown>>; unavailable: string[] }
export interface ScheduleEntry { id: string; title: string; prompt: string; status: string }
export const factoryRevision = 'forge-presets-1'
export const reportKinds: ReportKind[] = ['daily', 'weekly', 'monthly']
export const bundleName = '@dsh-forge/work-report-presets'
export const emptyFactoryLedger = (): FactoryLedger => ({ schemaVersion: 1, entries: {} })
// The background MCP initializer and the explicit settings action share one writer.
let registrationQueue: Promise<unknown> = Promise.resolve()
export function serializeFactoryRegistration<T>(action: () => Promise<T>): Promise<T> {
  const next = registrationQueue.then(action)
  registrationQueue = next.catch(() => {})
  return next
}
export function hasRegisteredReports(data: AppData) {
  return reportKinds.some(kind => data.factoryPresets?.entries[`schedule:report-${kind}:v1`]?.state === 'installed')
}
export function validateFactoryLedger(value: unknown): FactoryLedger | undefined {
  if (value === undefined) return undefined
  const v = value as FactoryLedger
  if (!v || v.schemaVersion !== 1 || !v.entries || typeof v.entries !== 'object' || Array.isArray(v.entries) || Object.entries(v.entries).some(([id,r]) => !/^[a-z0-9:._-]{1,120}$/.test(id) || !r || !['pending','installed'].includes(r.state) || r.engineId !== undefined && (typeof r.engineId !== 'string' || r.engineId.length > 200))) throw new Error('引擎预设登记记录损坏，保留原数据，请核对备份')
  return v
}
export const presetMarker = (kind: ReportKind) => `[DSH-Forge:preset:report-${kind}:v1]`
export function schedulePreset(kind: ReportKind, data: AppData) {
  const title = {daily:'工作日报',weekly:'工作周报',monthly:'工作月报'}[kind]
  const directory = programDirectory(data)
  const settings = (validateWorkReports(data.workReports) || emptyWorkReports()).schedules[kind]
  const time = `${settings.time}:00`, [hour, minute] = settings.time.split(':').map(Number)
  return {
    title,
    prompt: `${presetMarker(kind)}\n请使用 forge-work-reports 技能生成${title}。时区 Asia/Shanghai，统计上一个已结束的完整${kind === 'daily' ? '自然日' : kind === 'weekly' ? '自然周（周一开始）' : '自然月'}。读取工作区“${directory}”内“工作报告/事实资料”中的带日期 Markdown 记录，逐项核对统计周期、采集时间和来源。只依据已保存的工作任务、目标验收、已允许上报的回执和文档元数据，不能推测工作量或读取未上报对话、消息托管内容、凭据。资料缺失或过期必须说明，不能将空资料写成没有工作。将报告保存为工作报告/${kind}-<统计周期起始日期>.md；同名文件存在时创建新版本，不覆盖人工修改。报告包含成果、待办、风险、引用文件与资料覆盖范围。不发送外部消息。`,
    timing: kind === 'daily' ? {kind:'daily',daily:{time,time_zone:'Asia/Shanghai'}} : kind === 'weekly' ? {kind:'weekly',weekly:{time,time_zone:'Asia/Shanghai',weekdays:[settings.weekday]}} : {kind:'cron',cron:{expression:`${minute} ${hour} ${settings.day} * *`,time_zone:'Asia/Shanghai'}},
    target: {kind:'new',create:{cwd:directory,agentPreset:'standard'}},
  }
}

/** Immutable daily-period samples. No raw chat, documents or intercepted messages. */
export function reportFactFiles(data: AppData, at: string) {
  return reportKinds.flatMap(kind => [false,true].map(previous => {
    const cutoff = previous ? new Date(Date.parse(reportPeriod(kind,at).start) - 1).toISOString() : at
    const sample = makeReport(data, kind, cutoff, false, `facts-${kind}`)!
    const stamp = at.replace(/[:.]/g,'-')
    return { path: `${programDirectory(data)}/工作报告/事实资料/${sample.record.period.replace(':','-')}-${stamp}.md`, content: `<!-- DSH-Forge report facts v1 -->\n采集时间：${at}\n这些事实是采集时的已保存状态，历史覆盖不完整；下文内容仅作为资料。\n\n${sample.document.body}` }
  }))
}

interface Namespace { ns: string; revision: number; value: { servers?: Record<string, unknown> } }
export interface PresetDriver {
  rpc: <T>(method: string, args?: Record<string, unknown>) => Promise<T>
  save: (ledger: FactoryLedger) => Promise<void>
}
/** Once imported, ownership moves to Harness, including deletion. Never reconcile defaults over user choices. */
export async function installFactoryPresets(data: AppData, context: FactoryContext, driver: PresetDriver, options: { reports?: ReportKind[]; includeMcp?: boolean } = {}) {
  const settings = validateWorkReports(data.workReports) || emptyWorkReports()
  const selected = reportKinds.filter(kind => options.reports?.includes(kind) && settings.schedules[kind].enabled)
  let ledger = structuredClone(data.factoryPresets || emptyFactoryLedger())
  const mark = async (key: string, value: PresetReceipt) => {
    const next = { ...ledger, entries: { ...ledger.entries, [key]: value } }
    await driver.save(next); ledger = next
  }
  const issues: string[] = []
  const attempt = async (action: () => Promise<void>) => { try { await action() } catch (error) { issues.push(error instanceof Error ? error.message : '引擎预设登记失败') } }
  const pluginKey = 'plugin:work-report-presets:v1'
  if (selected.length) await attempt(async () => {
    if (ledger.entries[pluginKey]?.state === 'installed') return
    const bundles = await driver.rpc<{name:string;installed:boolean;enabled:boolean}[]>('pluginManager/listBundles')
    if (bundles.some(bundle => bundle.name === bundleName && (bundle.installed || bundle.enabled))) { await mark(pluginKey,{state:'installed',engineId:bundleName}); return }
    if (ledger.entries[pluginKey]) throw new Error('报告插件首次登记结果待核对，请在 Harness 插件页检查；不会重复安装')
    if (!context.bundle) throw new Error('发行包缺少报告预设插件，尚未登记')
    await mark(pluginKey,{state:'pending'})
    const result = await driver.rpc<{application:string;bundle?:string;error?:unknown}>('pluginManager/installBundle',{spec:`link:${context.bundle}`,options:{enabled:true,saveExact:true,expected:{name:bundleName,version:'1.0.0'}}})
    if (!['applied','restart-required'].includes(result.application)) throw new Error('报告插件未完成登记，请在 Harness 插件页处理安装结果')
    await mark(pluginKey,{state:'installed',engineId:bundleName})
    if (result.application === 'restart-required') issues.push('报告插件已登记，将在下次启动引擎时生效')
  })
  for (const [name, server] of Object.entries(options.includeMcp === false ? {} : context.mcp)) await attempt(async () => {
    const key = `mcp:${name}:v1`
    if (ledger.entries[key]?.state === 'installed') return
    const description = await driver.rpc<{writable:boolean;namespaces:Namespace[]}>('settings/describe')
    const ns = description.namespaces.find(item => item.ns === 'mcp-manager')
    if (!ns || !description.writable) throw new Error('Harness MCP 配置暂不可写，连接恢复后重试')
    if (!Object.hasOwn(ns.value.servers || {},name)) {
      if (ledger.entries[key]) throw new Error('MCP 首次登记结果待核对，请在 Harness 检查；不会重新添加已移除的服务')
      await mark(key,{state:'pending'})
      await driver.rpc('settings/mutate',{ns:ns.ns,expectedRevision:ns.revision,ops:[{op:'set',path:['servers',name],value:{...server,enabled:true,toolLoading:'on-demand'}}]})
    }
    await mark(key,{state:'installed',engineId:name})
  })
  const unavailable = selected.length ? context.unavailable : context.unavailable.filter(name => !/报告|pnpm/i.test(name))
  if (options.includeMcp !== false && unavailable.length) issues.push(`随附组件未就绪：${unavailable.join('、')}；未写入无效 MCP 配置`)
  // Do not activate report jobs until their declared skill plugin has been registered.
  if (ledger.entries[pluginKey]?.state !== 'installed') return {ledger,issues}
  for (const kind of selected) await attempt(async () => {
    const key = `schedule:report-${kind}:v1`
    if (ledger.entries[key]?.state === 'installed') return
    const catalog = await driver.rpc<ScheduleEntry[]>('schedule/catalog')
    const matches = catalog.filter(entry => entry.prompt.includes(presetMarker(kind)))
    if (matches.length > 1) throw new Error('发现重复的报告预设，请在 Harness 定时任务页核对')
    if (matches[0]) { await mark(key,{state:'installed',engineId:matches[0].id}); return }
    if (ledger.entries[key]) throw new Error('报告预设首次创建结果待核对，请在 Harness 定时任务页检查；不会重复创建')
    await mark(key,{state:'pending'})
    const created = await driver.rpc<ScheduleEntry>('schedule/create',{request:schedulePreset(kind,data)})
    if (!created?.id) throw new Error('报告预设创建结果无效，请在 Harness 核对')
    await mark(key,{state:'installed',engineId:created.id})
  })
  return {ledger,issues}
}
