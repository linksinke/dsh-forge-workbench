import { useState } from 'react'
import { Button } from '@/components/ui'
import { call, native, rpc } from '@/lib/native'
import type { AppData } from '@/model'
import { type ScheduleEntry, reportKinds } from './factory-presets'

export function FactoryPresetStatus({data,report}:{data:AppData;report:(message:string)=>void}) {
  const [catalog,setCatalog] = useState<ScheduleEntry[]>(), [busy,setBusy] = useState(false)
  const entries = data.factoryPresets?.entries || {}
  const refresh = async () => {
    setBusy(true)
    try { setCatalog(await rpc<ScheduleEntry[]>('schedule/catalog')) }
    catch { report('未能读取 Harness 定时任务，请确认引擎已连接') }
    finally { setBusy(false) }
  }
  return <div>
    <p className="muted">报告按设置中的选择登记，不在首次连接时自动启动。已登记任务的时间、启停、内容与删除由 DeepSeek Harness 管理，后续连接保留你的配置。</p>
    <div className="settings-actions"><Button disabled={!native} onClick={() => { void call('engine_open_ui').catch(reason=>report(String(reason))) }}>打开 Harness 管理</Button><Button disabled={!native || busy} onClick={() => { void refresh() }}>读取任务状态</Button></div>
    {reportKinds.map(kind=>{
      const entry=entries[`schedule:report-${kind}:v1`], actual=catalog?.find(item=>item.id===entry?.engineId)
      const label={daily:'工作日报',weekly:'工作周报',monthly:'工作月报'}[kind]
      return <p key={kind}>{label} · {catalog && entry?.state==='installed' ? actual ? actual.status==='active'?'已启用':actual.status==='paused'?'已暂停':'已结束' : '已在引擎中移除' : entry?.state==='installed'?'已登记，状态以 Harness 为准':entry?.state==='pending'?'写入结果待核对':'未登记'}</p>
    })}
    <p className="muted">报告技能插件 · {entries['plugin:work-report-presets:v1']?.state==='installed'?'已登记':'随报告登记'}；MCP 已登记 {Object.keys(entries).filter(key=>key.startsWith('mcp:') && entries[key].state==='installed').length} 项。有已登记报告时才同步来源资料；报告任务在引擎运行且模型可用时执行。</p>
  </div>
}
