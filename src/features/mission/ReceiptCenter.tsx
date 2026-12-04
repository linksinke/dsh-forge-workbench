import { useState } from 'react'
import { MessageSquare, Settings2, Volume2, VolumeX } from 'lucide-react'
import type { AppData, EngineStatus } from '@/model'
import { native } from '@/lib/native'
import { centerOf, namedSession, receiptLabels } from './agent-center'
import type { ReceiptSpeechControl } from './useReceiptSpeech'
import './receipts.css'
import { reportsToConsole } from './report-routing'

export function ReceiptCenter({data,engine,onSession,update,speech,live}:{data:AppData;engine:EngineStatus;onSession:(id:string)=>void;update?:(fn:(s:AppData)=>AppData)=>void;speech?:ReceiptSpeechControl;live?:boolean}) {
  const state=centerOf(data)
  const [task,setTask]=useState(''),[settings,setSettings]=useState(false),[consoleOnly,setConsoleOnly]=useState(true)
  const agents=state.agents.filter(a=>!task||a.missionId===task)
  const receipts=state.receipts.filter(r=>(!task||r.missionId===task)&&(!consoleOnly||reportsToConsole(state,r)))
  const connected=live ?? (engine.status==='running'&&engine.connected!==false)
  const change=(fn:(c:typeof state)=>typeof state)=>update?.(s=>({...s,agentCenter:fn(centerOf(s))}))
  return <section className="receipt-center" aria-label="任务回执中心">
    <header className="receipt-controls"><select aria-label="回执任务筛选" value={task} onChange={e=>setTask(e.target.value)}><option value="">全部任务与节点</option>{state.tasks.slice().reverse().map(t=><option value={t.missionId} key={t.missionId}>{t.code} · {data.missions.find(m=>m.id===t.missionId)?.title||'已归档任务'}</option>)}</select><button title="身份与完成播报设置" aria-label="身份与完成播报设置" aria-expanded={settings} onClick={()=>setSettings(v=>!v)}><Settings2 size={14}/></button></header>
    {settings&&<div className="receipt-settings">
      <label>主节点名称<input aria-label="主节点名称" maxLength={40} defaultValue={state.hubName} onBlur={e=>{const value=e.target.value.trim();if(value)change(c=>({...c,hubName:value}));else e.target.value=state.hubName}}/></label>
      <label>新任务前缀<input aria-label="新任务前缀" maxLength={12} defaultValue={state.prefix} pattern="[A-Za-z0-9_-]{1,12}" onBlur={e=>{if(/^[A-Za-z0-9_-]{1,12}$/.test(e.target.value))change(c=>({...c,prefix:e.target.value}));else e.target.value=state.prefix}}/></label>
      <label><input type="checkbox" checked={state.voice.enabled} onChange={e=>{change(c=>({...c,voice:{...c.voice,enabled:e.target.checked}}));if(!e.target.checked)speech?.stop()}}/>语音播报</label>
      {state.voice.enabled&&<><label>播报范围<select aria-label="播报范围" value={state.voice.scope} onChange={e=>change(c=>({...c,voice:{...c.voice,scope:e.target.value as typeof c.voice.scope}}))}><option value="important">仅重要消息</option><option value="completed">完成与重要消息</option><option value="all">节点结束、完成与重要消息</option></select></label>
        <button className="receipt-arm" disabled={!speech?.available} onClick={()=>speech?.armed?speech.stop():speech?.arm()}>{speech?.armed?<VolumeX size={13}/>:<Volume2 size={13}/>} {speech?.armed?'暂停本次播报':'恢复本次播报'}</button>
        <small>{speech?.speaking?'正在播报':speech?.armed?'后续新回执会按设置播报':'本次运行已暂停；历史回执不会补播'}</small>{!speech?.available&&<small>系统语音尚不可用；不调用云端语音。</small>}
        {task&&<label><input type="checkbox" checked={!state.voice.mutedTasks.includes(task)} onChange={e=>change(c=>({...c,voice:{...c.voice,mutedTasks:e.target.checked?c.voice.mutedTasks.filter(id=>id!==task):[...new Set([...c.voice.mutedTasks,task])]}}))}/>播报当前任务</label>}
      </>}{speech?.error&&<p role="status">{speech.error}</p>}
    </div>}
    <div className="receipt-summary"><button aria-pressed={consoleOnly} onClick={()=>setConsoleOnly(value=>!value)}>{consoleOnly?'命令台收件 · 切换全部回执':'全部回执 · 切换命令台收件'}</button> · {receipts.length} 条 · 已发现 {agents.filter(a=>a.role==='branch').length} 个分支 · {connected?agents.filter(a=>a.status==='running').length:'—'} 运行{!connected&&' · 引擎未连接'}</div>
    <div className="receipt-scroll">
      <details className="receipt-roster"><summary>节点名册（{agents.length}） · 点击定位对话</summary><div className="receipt-agents">{agents.slice(0,100).map(agent=><button key={agent.sessionId} className={connected&&agent.status==='running'?'working':''} onClick={()=>onSession(agent.sessionId)} title={`${agent.name}\n${agent.error||agent.sessionId}`}><i/><span><strong>{agent.name}</strong><small>{agent.role==='main'?'任务主控':agent.role==='branch'?`并行节点 ${String(agent.ordinal).padStart(2,'0')}`:'独立会话'} · {!connected?'待同步':agent.error?'读取异常':({unknown:'待同步',idle:'空闲',running:'执行中',waiting:'待处理',ended:'执行结束',failed:'异常',cancelled:'已停止'})[agent.status]}{agent.historyGap?' · 历史未完整覆盖':''}</small></span><MessageSquare size={13}/></button>)}</div></details>
      {receipts.slice(0,100).map(receipt=><article key={receipt.id} className={`receipt-item ${receipt.kind}`}><header><button onClick={()=>onSession(receipt.sessionId)} title="定位此节点对话">{namedSession(data,receipt.sessionId)}</button><em>{receiptLabels[receipt.kind]||receipt.kind}</em></header><p>{receipt.summary}</p><footer><time>{new Date(receipt.createdAt).toLocaleTimeString('zh-CN',{hour12:false})}</time><span>{receipt.source==='engine'?`官方事件 #${receipt.seq}`:'任务状态'}{receipt.replayed?' · 历史恢复':''}</span>{state.deliveries.find(d=>d.receiptId===receipt.id)&&<span title={state.deliveries.find(d=>d.receiptId===receipt.id)?.error}>语音 {({reserved:'待确认',spoken:'已播报',failed:'失败'})[state.deliveries.find(d=>d.receiptId===receipt.id)!.status]}</span>}</footer></article>)}
      {!agents.length&&!receipts.length&&<div className="receipt-empty">任务下发后会在这里登记主控、实际分支及返回进度。{!native&&'当前为浏览器预览。'}</div>}
    </div>
  </section>
}
