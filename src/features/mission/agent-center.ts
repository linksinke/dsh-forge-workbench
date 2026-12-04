import type { AppData, WorkNotification } from '../../model/index.ts'
import { contentText, type WireEvent } from '../chat/conversation.ts'
import { reportsToConsole, reportRule, validateReportRules, type ConversationReportRule } from './report-routing.ts'

export type AgentState = 'unknown' | 'idle' | 'running' | 'waiting' | 'ended' | 'failed' | 'cancelled'
export interface TaskIdentity { missionId: string; code: string; stem: string; createdAt: string }
export interface NamedAgent {
  sessionId: string; name: string; role: 'main' | 'branch' | 'conversation'; ordinal: number
  missionId?: string; parentSessionId?: string; mode?: 'unknown' | 'one-shot' | 'continuable'
  status: AgentState; lastSeq?: number; observedAt?: string; error?: string; historyGap?: boolean
}
export interface AgentReceipt {
  id: string; sessionId: string; missionId?: string; kind: string; summary: string; createdAt: string
  source: 'engine' | 'mission'; seq?: number; replayed?: boolean
}
export interface VoiceDelivery { receiptId: string; status: 'reserved' | 'spoken' | 'failed'; at: string; error?: string }
export type VoiceScope = 'important' | 'completed' | 'all'
export interface VoiceSettings {
  enabled: boolean
  scope: VoiceScope
  mutedTasks: string[]
  voiceURI: string
  rate: number
  pitch: number
  volume: number
  cooldownSeconds: number
}
export interface AgentCenterState {
  reporting?: ConversationReportRule[]
  prefix: string; hubName: string; sequences: Record<string, number>; tasks: TaskIdentity[]; agents: NamedAgent[]
  receipts: AgentReceipt[]; voice: VoiceSettings; deliveries: VoiceDelivery[]
}
export interface AgentSession {
  sessionId: string; running: boolean; parentSessionId?: string; origin?: string; updatedAt?: number
  projections?: { values: Record<string, unknown> }
}
export interface AgentObservation { sessionId: string; events?: WireEvent[]; hasMore?: boolean; error?: string; mode?: 'one-shot'|'continuable' }
export const defaultVoiceSettings = (): VoiceSettings => ({ enabled: false, scope: 'completed', mutedTasks: [], voiceURI: '', rate: 1, pitch: 1, volume: .8, cooldownSeconds: 10 })
export const emptyAgentCenter = (): AgentCenterState => ({ prefix: 'DSH', hubName: 'DSH · 星海中枢', sequences: {}, tasks: [], agents: [], receipts: [], voice: defaultVoiceSettings(), deliveries: [] })
const words = ['云帆','星舟','听澜','青岚','知行','北辰','星河','远山','海棠','追光','溪桥','墨羽','拾光','望舒','云鹤','明川']
const hash = (value: string) => [...value].reduce((n,c) => (Math.imul(n,31)+c.charCodeAt(0))>>>0,17)
const stamp = (value: string) => {
  const time = new Date(value)
  if (!Number.isFinite(time.getTime())) return 'UNDATED'
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(time)
  return ['year','month','day'].map(kind=>parts.find(p=>p.type===kind)?.value).join('')
}
const appendReceipts = (state: AgentCenterState, additions: AgentReceipt[]) => {
  const known = new Set(state.receipts.map(item=>item.id))
  return [...additions.filter(item=>{if(known.has(item.id))return false;known.add(item.id);return true}).reverse(),...state.receipts].slice(0,800)
}
export const centerOf = (data: Pick<AppData,'agentCenter'>) => data.agentCenter || emptyAgentCenter()
export const namedSession = (data: Pick<AppData,'agentCenter'>, id: string, fallback = '') => data.agentCenter?.agents.find(item=>item.sessionId===id)?.name || fallback || `会话 ${id.slice(0,8)}`

/** 任务编号在同一次持久化变更中预留；跨日及删除旧任务都不回收编号。 */
export function withMissionIdentities(previous: AppData, next: AppData, time = new Date().toISOString(), random: () => string = () => crypto.randomUUID()): AppData {
  if (previous.missions === next.missions) return next
  const old = centerOf(next)
  const state = { ...old, sequences:{...old.sequences}, tasks:[...old.tasks], agents:[...old.agents] }
  const additions: AgentReceipt[] = []
  const missions = next.missions.map(mission=>{
    let identity = state.tasks.find(item=>item.missionId===mission.id)
    if (!identity) {
      const day = stamp(mission.createdAt), number = Math.max(state.sequences[day] || 0,...state.tasks.filter(t=>stamp(t.createdAt)===day).map(t=>Number(t.code.split('-').at(-1))||0))+1
      if(!Number.isSafeInteger(number))throw new Error('任务流水号超出范围')
      state.sequences[day]=number
      identity={missionId:mission.id,code:`${state.prefix}-${day}-${String(number).padStart(4,'0')}`,stem:words[hash(random())%words.length],createdAt:mission.createdAt}
      state.tasks.push(identity)
    }
    let agent = state.agents.find(item=>item.sessionId===mission.sessionId)
    if(!agent || agent.role==='conversation') {
      agent={sessionId:mission.sessionId,name:`${identity.code}·${identity.stem}主控`,role:'main',ordinal:0,missionId:mission.id,status:'unknown'}
      state.agents=[...state.agents.filter(a=>a.sessionId!==mission.sessionId),agent]
    }
    const before = previous.missions.find(item=>item.id===mission.id)
    if (before && (before.requestId!==mission.requestId || before.status!==mission.status || before.verification?.status!==mission.verification?.status)) {
      const kind = mission.status==='verify' ? mission.verification?.status==='pass' ? 'verified' : ['fail','error'].includes(mission.verification?.status||'') ? 'failed' : 'ended' : ({running:'running',input:'waiting',error:'failed',cancelled:'cancelled'} as Record<string,string>)[mission.status] || 'scheduled'
      additions.push({id:`mission:${mission.id}:${mission.requestId}:${mission.status}:${mission.verification?.status||''}`,sessionId:mission.sessionId,missionId:mission.id,kind,summary:mission.verification?.summary || mission.lastError || ({verified:'产物已核验',ended:'执行结束，产物待核验',running:'主控开始执行',waiting:'等待输入',failed:'执行异常',cancelled:'执行停止',scheduled:'目标已进入执行流程'} as Record<string,string>)[kind],createdAt:time,source:'mission'})
    }
    return mission.taskCode===identity.code && mission.agentName===agent.name ? mission : {...mission,taskCode:identity.code,agentName:agent.name}
  })
  state.receipts=appendReceipts(state,additions)
  return {...next,missions,agentCenter:state}
}

/** 命名登记只采用官方父子关系；ordinary fork 不冒充多开智能体。 */
export function registerAgents(data: AppData, sessions: AgentSession[], random: () => string = () => crypto.randomUUID()): AgentCenterState {
  const old = centerOf(data), state = {...old,sequences:{...old.sequences},agents:old.agents.map(item=>({...item}))}
  const incoming = new Map(sessions.map(s=>[s.sessionId,s]))
  const pending = [...sessions].sort((a,b)=>(a.updatedAt||0)-(b.updatedAt||0)||a.sessionId.localeCompare(b.sessionId))
  for(let round=0;round<=sessions.length;round++) {
    let added=0
    for(const session of pending) {
      const existing=state.agents.find(a=>a.sessionId===session.sessionId)
      if(existing && !(existing.role==='conversation'&&session.origin==='subagent'&&session.parentSessionId&&state.agents.some(a=>a.sessionId===session.parentSessionId)))continue
      const parent=session.origin==='subagent' && session.parentSessionId ? state.agents.find(a=>a.sessionId===session.parentSessionId):undefined
      if(session.origin==='subagent' && session.parentSessionId && incoming.has(session.parentSessionId) && !parent)continue
      const task=state.tasks.find(t=>t.missionId===parent?.missionId)
      const ordinal=parent ? Math.max(0,...state.agents.filter(a=>a.missionId===parent.missionId&&a.role==='branch').map(a=>a.ordinal))+1 : (state.sequences.CHAT||0)+1
      if(!parent)state.sequences.CHAT=ordinal
      if(existing)state.agents=state.agents.filter(a=>a.sessionId!==session.sessionId)
      state.agents.push({...existing,sessionId:session.sessionId,name:parent ? `${task?.code||parent.name}·${task?.stem||'分支'}${String(ordinal).padStart(2,'0')}` : `${state.prefix}-CHAT·${words[hash(random())%words.length]}${String(ordinal).padStart(2,'0')}`,role:parent?'branch':'conversation',ordinal,missionId:parent?.missionId,parentSessionId:parent?.sessionId,mode:parent?'unknown':undefined,status:existing?.status||'unknown'})
      added++
    }
    if(!added)break
  }
  return state
}

export function agentAddress(agent: NamedAgent) {
  return agent.parentSessionId ? {kind:'subagent',parentSessionId:agent.parentSessionId,childSessionId:agent.sessionId,mode:agent.mode||'unknown'} : {kind:'session',sessionId:agent.sessionId}
}
export function agentPrompt(agent: NamedAgent, requestId: string, text: string) {
  if(agent.parentSessionId && agent.mode!=='continuable')throw new Error(agent.mode==='one-shot'?'此节点是一次性子任务，请向它的主控继续提问':'正在核对子节点是否支持继续对话')
  const content=[{type:'text',text}]
  return agent.parentSessionId ? {method:'subagents/prompt',args:{request:{childSessionId:agent.sessionId,requestId,delivery:'queue',content,clientTimeZone:'Asia/Shanghai'}}} : {method:'session/prompt',args:{request:{sessionId:agent.sessionId,requestId,mode:'queue',content,clientTimeZone:'Asia/Shanghai'}}}
}

function eventReceipt(event: WireEvent): {kind:string;summary:string;status?:AgentState} | undefined {
  if(event.type==='turn/start')return {kind:'running',summary:'节点开始执行',status:'running'}
  if(event.type==='assistant/message')return {kind:'progress',summary:contentText((event.data.message as {content?:unknown}|undefined)?.content).slice(0,600)||'已返回一条回复'}
  if(event.type==='tool/call')return {kind:'progress',summary:`正在调用工具 ${String(event.data.name||'').slice(0,100)}`}
  if(event.type==='turn/end') {
    const reason=event.data.reason as {kind?:string;error?:{message?:string}}|undefined
    return reason?.kind==='completed' ? {kind:'ended',summary:'本轮执行结束；产物是否通过以任务核验为准',status:'ended'} : reason?.kind==='aborted' ? {kind:'cancelled',summary:'节点本轮已停止',status:'cancelled'} : {kind:'failed',summary:reason?.error?.message?.slice(0,600)||'节点本轮异常结束',status:'failed'}
  }
}

/** 列表空闲不等于完成。只使用结束事件证明结束，读取失败明确转待同步。 */
export function collectReceipts(data: AppData, sessions: AgentSession[], observations: AgentObservation[], time = new Date().toISOString(), since = 0): AppData {
  const previous = centerOf(data), state=registerAgents(data,sessions), additions:AgentReceipt[]=[]
  for(const agent of state.agents) {
    const session=sessions.find(s=>s.sessionId===agent.sessionId), read=observations.find(o=>o.sessionId===agent.sessionId)
    if(!session)continue
    const beforeStatus=agent.status, beforeSeq=agent.lastSeq, beforeError=agent.error
    if(session.running)agent.status='running'
    else if(agent.status==='running')agent.status='unknown'
    if(!read)continue
    if(read.error) {
      agent.error=read.error.slice(0,400);agent.status='unknown'
      continue
    }
    agent.error=undefined
    if(read.mode)agent.mode=read.mode
    const events=[...(read.events||[])].filter(e=>e&&Number.isSafeInteger(e.seq)&&e.seq>=0).sort((a,b)=>a.seq-b.seq)
    if(read.hasMore && events.length && (agent.lastSeq===undefined||events[0].seq>agent.lastSeq+1))agent.historyGap=true
    if(!read.hasMore)agent.historyGap=false
    const last=agent.lastSeq??-1
    for(const event of events) {
      if(event.type==='subagent/descriptor') {
        const mode=event.data.mode
        if(mode==='one-shot'||mode==='continuable')agent.mode=mode
      }
      if(event.seq<=last)continue
      const result=eventReceipt(event)
      if(result) {
        if (result.kind === 'ended') {
          const start = events.filter(item => item.seq < event.seq && item.type === 'turn/start').at(-1)
          const reply = start && events.filter(item => item.seq > start.seq && item.seq < event.seq && item.type === 'assistant/message').at(-1)
          const text = reply && contentText((reply.data.message as {content?:unknown}|undefined)?.content).slice(0,600)
          if (text) result.summary += `\n${text}`
        }
        if(result.status)agent.status=result.status
        additions.push({id:`engine:${agent.sessionId}:${event.seq}`,sessionId:agent.sessionId,missionId:agent.missionId,...result,summary:result.summary,createdAt:event.time>0&&Number.isFinite(new Date(event.time).getTime())?new Date(event.time).toISOString():time,source:'engine',seq:event.seq,replayed:!event.time||event.time<since})
      }
      agent.lastSeq=Math.max(agent.lastSeq??-1,event.seq)
    }
    // 最新列表观察优先于尚未落结束事件的历史；不把旧结束点覆盖当前运行。
    if(session.running)agent.status='running'
    if(agent.status!==beforeStatus||agent.lastSeq!==beforeSeq||beforeError||!agent.observedAt)agent.observedAt=time
  }
  state.receipts=appendReceipts(state,additions)
  if(JSON.stringify(state)===JSON.stringify(previous))return data
  const existing=new Set(data.notifications.map(n=>n.id))
  const notices:WorkNotification[]=additions.filter(r=>reportsToConsole(state,r)&&['ended','failed'].includes(r.kind)&&state.agents.find(a=>a.sessionId===r.sessionId)?.role==='branch'&&data.missions.some(m=>m.id===r.missionId)).map<WorkNotification>(r=>({id:`agent-receipt:${r.id}`,kind:'mission',entityId:r.missionId!,sessionId:r.sessionId,sceneId:data.missions.find(m=>m.id===r.missionId)!.sceneId,event:`branch-${r.kind}`,title:r.kind==='ended'?'并行节点返回回执':'并行节点执行异常',detail:`${namedSession({agentCenter:state},r.sessionId)}\n${r.summary}`,createdAt:r.createdAt,level:r.kind==='failed'?'error':'info',read:false})).filter(n=>!existing.has(n.id))
  return {...data,agentCenter:state,notifications:notices.length?[...notices.reverse(),...data.notifications].slice(0,200):data.notifications}
}

export const receiptLabels:Record<string,string>={running:'执行中',progress:'进度',waiting:'待处理',ended:'执行结束',verified:'核验通过',failed:'异常',cancelled:'已停止',scheduled:'已调度'}
export function eligibleSpeech(state:AgentCenterState,receipt:AgentReceipt) {
  if (!reportsToConsole(state,receipt) || !reportRule(state,receipt.sessionId).voice) return false
  const conversationEnded=state.voice.scope!=='important'&&receipt.kind==='ended'&&receipt.source==='engine'&&state.agents.find(agent=>agent.sessionId===receipt.sessionId)?.role==='conversation'
  const conversationImportant=['failed','waiting'].includes(receipt.kind)&&!receipt.missionId
  return state.voice.enabled&&!receipt.replayed&&!state.voice.mutedTasks.includes(receipt.missionId||'')&&!state.deliveries.some(d=>d.receiptId===receipt.id)&& (conversationImportant||state.voice.scope!=='important'&&receipt.kind==='verified'||conversationEnded||state.voice.scope==='all'&&receipt.kind==='ended'&&receipt.source==='engine')
}

function normalizeVoice(value: unknown): VoiceSettings {
  const defaults=defaultVoiceSettings(), voice=value as Omit<Partial<VoiceSettings>,'scope'>&{scope?:VoiceScope|'task'}
  if(!voice||typeof voice!=='object'||Array.isArray(voice)||typeof voice.enabled!=='boolean'||!Array.isArray(voice.mutedTasks)||!voice.mutedTasks.every(item=>typeof item==='string'))throw new Error('智能体身份或回执配置损坏，原数据已保留')
  const scope=voice.scope==='task'?'completed':voice.scope
  const normalized:VoiceSettings={...defaults,...voice,scope:scope||defaults.scope}
  if(!['important','completed','all'].includes(normalized.scope)||typeof normalized.voiceURI!=='string'||normalized.voiceURI.length>300||typeof normalized.rate!=='number'||normalized.rate<.5||normalized.rate>2||typeof normalized.pitch!=='number'||normalized.pitch<.5||normalized.pitch>2||typeof normalized.volume!=='number'||normalized.volume<0||normalized.volume>1||typeof normalized.cooldownSeconds!=='number'||normalized.cooldownSeconds<0||normalized.cooldownSeconds>120)throw new Error('语音播报配置损坏，原数据已保留')
  return normalized
}

export function validateAgentCenter(value: unknown): AgentCenterState {
  if(value===undefined)return emptyAgentCenter()
  const v=value as AgentCenterState
  const voice=normalizeVoice(v?.voice)
  const string=(x:unknown)=>typeof x==='string'
  const unique=(items:unknown[],key:string)=>new Set(items.map(x=>(x as Record<string,unknown>)[key])).size===items.length
  if(!v||typeof v!=='object'||Array.isArray(v)||!string(v.prefix)||!/^[A-Za-z0-9_-]{1,12}$/.test(v.prefix)||!string(v.hubName)||!v.hubName.trim()||v.hubName.length>40||!v.sequences||typeof v.sequences!=='object'||Array.isArray(v.sequences)||Object.values(v.sequences).some(x=>!Number.isSafeInteger(x)||x<0)||!Array.isArray(v.tasks)||!Array.isArray(v.agents)||!Array.isArray(v.receipts)||!Array.isArray(v.deliveries))throw new Error('智能体身份或回执配置损坏，原数据已保留')
  if(v.tasks.some(t=>!t||![t.missionId,t.code,t.stem,t.createdAt].every(string))||!unique(v.tasks,'missionId')||!unique(v.tasks,'code')||v.agents.some(a=>!a||![a.sessionId,a.name].every(string)||!['main','branch','conversation'].includes(a.role)||!['unknown','idle','running','waiting','ended','failed','cancelled'].includes(a.status)||!Number.isSafeInteger(a.ordinal)||a.ordinal<0||a.lastSeq!==undefined&&(!Number.isSafeInteger(a.lastSeq)||a.lastSeq<0)||a.mode!==undefined&&!['unknown','one-shot','continuable'].includes(a.mode))||!unique(v.agents,'sessionId')||v.receipts.some(r=>!r||![r.id,r.sessionId,r.kind,r.summary,r.createdAt].every(string)||!['engine','mission'].includes(r.source)||r.replayed!==undefined&&typeof r.replayed!=='boolean')||!unique(v.receipts,'id')||v.deliveries.some(d=>!d||![d.receiptId,d.at].every(string)||!['reserved','spoken','failed'].includes(d.status))||!unique(v.deliveries,'receiptId'))throw new Error('智能体身份或回执字段损坏，原数据已保留')
  if(v.agents.some(a=>[a.missionId,a.parentSessionId,a.observedAt,a.error].some(x=>x!==undefined&&!string(x))||a.historyGap!==undefined&&typeof a.historyGap!=='boolean')||v.receipts.some(r=>r.missionId!==undefined&&!string(r.missionId)||r.seq!==undefined&&(!Number.isSafeInteger(r.seq)||r.seq<0))||v.deliveries.some(d=>d.error!==undefined&&!string(d.error)))throw new Error('智能体关联字段损坏，原数据已保留')
  return {...v,voice,reporting:validateReportRules(v.reporting),receipts:v.receipts.slice(0,800),deliveries:v.deliveries.slice(-800)}
}
