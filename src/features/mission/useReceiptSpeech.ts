import { useEffect, useRef, useState } from 'react'
import type { AppData, WorkNotification } from '@/model'
import { centerOf, eligibleSpeech, type AgentCenterState, type AgentReceipt } from './agent-center.ts'
import { receiptSpeechText } from './receipt-speech.ts'
import { reportRule, reportsToConsole } from './report-routing.ts'

export interface SpeechVoiceOption { id:string; name:string; lang:string; local:boolean }
export interface ReceiptSpeechControl {
  armed:boolean; available:boolean; speaking:boolean; error:string; voices:SpeechVoiceOption[]
  arm:()=>void; stop:()=>void; test:()=>Promise<void>
}
type Change=(fn:(s:AppData)=>AppData)=>void
type Announcement={id:string;priority:number;receipt?:AgentReceipt;notification?:WorkNotification}

const importantEvents=new Set(['input','recovering','failed','verification-failed','branch-failed'])
export function eligibleNotificationSpeech(state:AgentCenterState,item:WorkNotification,sessionId?:string) {
  const id=`notification:${item.id}`
  sessionId=item.sessionId || sessionId
  if (sessionId) {
    const rule=reportRule(state,sessionId)
    if (!rule.voice || !reportsToConsole(state,{id,sessionId,kind:importantEvents.has(item.event)||item.level==='error'?'failed':'verified',summary:item.detail,createdAt:item.createdAt,source:'mission'})) return false
  }
  if(!state.voice.enabled||state.deliveries.some(delivery=>delivery.receiptId===id))return false
  if(importantEvents.has(item.event)||item.level==='error')return true
  return state.voice.scope!=='important'&&item.event==='done'
}

function notificationSpeechText(item:WorkNotification) {
  const subject=item.detail.split('\n').map(line=>line.trim()).find(Boolean)||item.title
  const lead:Record<string,string>={input:'目标需要处理',recovering:'目标等待恢复',failed:'目标执行失败','verification-failed':'产物核验未通过','branch-failed':'并行节点执行异常',done:'任务已完成'}
  return `${lead[item.event]||item.title}，${subject.replace(/[。！？!?]+$/,'')}。`
}

function voiceFor(voices:SpeechSynthesisVoice[],uri:string) {
  return voices.find(item=>item.voiceURI===uri)||voices.find(item=>item.localService&&/^zh/i.test(item.lang))||voices.find(item=>/^zh/i.test(item.lang))||voices.find(item=>item.localService)||voices[0]
}

/** 统一处理回执与重要通知；历史不补播，新事件先落预留再发声。 */
export function useReceiptSpeech(data:AppData|undefined, update:Change, persist:(fn:(s:AppData)=>AppData)=>Promise<void>):ReceiptSpeechControl {
  const [armed,setArmed]=useState(false),[available,setAvailable]=useState(false),[speaking,setSpeaking]=useState(false),[error,setError]=useState(''),[voices,setVoices]=useState<SpeechVoiceOption[]>([])
  const current=useRef(data),systemVoices=useRef<SpeechSynthesisVoice[]>([]),initialized=useRef(false),seenReceipts=useRef(new Set<string>()),seenNotifications=useRef(new Set<string>())
  const live=useRef(false),busy=useRef(false),pending=useRef<Announcement[]>([]),timer=useRef<number|null>(null),nextAllowedAt=useRef(0),cancelSpeech=useRef<()=>void>(()=>{}),scheduleRef=useRef<()=>void>(()=>{})
  current.current=data

  const selectedVoice=()=>{
    const state=current.current?centerOf(current.current):undefined
    return voiceFor(systemVoices.current,state?.voice.voiceURI||'')
  }
  const speak=(text:string,preview=false)=>new Promise<void>((resolve,reject)=>{
    const state=current.current?centerOf(current.current):undefined,voice=selectedVoice()
    if(!live.current||!state||!voice||!preview&&!state.voice.enabled){reject(new Error('语音播报已暂停或没有可用的系统语音'));return}
    const utterance=new SpeechSynthesisUtterance(text.slice(0,360));utterance.voice=voice;utterance.lang=voice.lang;utterance.rate=state.voice.rate;utterance.pitch=state.voice.pitch;utterance.volume=state.voice.volume
    let finished=false
    const finish=(failure?:string)=>{if(finished)return;finished=true;clearTimeout(timeout);cancelSpeech.current=()=>{};setSpeaking(false);failure?reject(new Error(failure)):resolve()}
    const timeout=setTimeout(()=>{speechSynthesis.cancel();finish('播报超时')},45000)
    cancelSpeech.current=()=>{speechSynthesis.cancel();finish('播报已取消')}
    utterance.onend=()=>finish();utterance.onerror=event=>finish(event.error||'语音失败')
    setSpeaking(true);setError('');try{speechSynthesis.speak(utterance)}catch(value){finish(String(value))}
  })

  scheduleRef.current=()=>{
    if(timer.current||busy.current||!pending.current.length||!live.current)return
    const delay=Math.max(900,nextAllowedAt.current-Date.now())
    timer.current=setTimeout(()=>{
      timer.current=null
      const latest=current.current
      if(!latest||!live.current)return
      const state=centerOf(latest),batch=pending.current.splice(0,8)
      const selected=batch.filter(item=>item.receipt?eligibleSpeech(state,item.receipt):item.notification?eligibleNotificationSpeech(state,item.notification,latest.missions.find(m=>m.id===item.notification!.entityId)?.sessionId):false)
      if(!selected.length){scheduleRef.current();return}
      busy.current=true
      const ids=selected.map(item=>item.id)
      const receiptText=receiptSpeechText(state,selected.flatMap(item=>item.receipt?[item.receipt]:[]))
      const noticeText=selected.flatMap(item=>item.notification?[notificationSpeechText(item.notification)]:[]).join(' ')
      const text=[noticeText,receiptText].filter(Boolean).join(' ').slice(0,360)
      void persist(source=>{
        const center=centerOf(source),known=new Set(center.deliveries.map(item=>item.receiptId))
        return {...source,agentCenter:{...center,deliveries:[...center.deliveries,...ids.filter(id=>!known.has(id)).map(receiptId=>({receiptId,status:'reserved' as const,at:new Date().toISOString()}))].slice(-800)}}
      }).then(()=>{
        const source=current.current
        if (!source) throw new Error('工作台已关闭，播报取消')
        const currentState=centerOf(source)
        // Reservation may await disk I/O; recheck current routing before emitting audio.
        const checkState={...currentState,deliveries:currentState.deliveries.filter(item=>!ids.includes(item.receiptId))}
        if (!selected.every(item=>item.receipt?eligibleSpeech(checkState,item.receipt):item.notification?eligibleNotificationSpeech(checkState,item.notification,source.missions.find(m=>m.id===item.notification!.entityId)?.sessionId):false)) throw new Error('上报或播报规则已改变，本批播报取消')
        return speak(text)
      }).then(()=>{
        update(source=>{const center=centerOf(source);return {...source,agentCenter:{...center,deliveries:center.deliveries.map(item=>ids.includes(item.receiptId)?{...item,status:'spoken' as const,at:new Date().toISOString(),error:undefined}:item)}}})
      }).catch(value=>{
        const failure=String(value);setError(failure)
        update(source=>{const center=centerOf(source);return {...source,agentCenter:{...center,deliveries:center.deliveries.map(item=>ids.includes(item.receiptId)?{...item,status:'failed' as const,at:new Date().toISOString(),error:failure}:item)}}})
      }).finally(()=>{
        const latestState=current.current?centerOf(current.current):state
        nextAllowedAt.current=Date.now()+latestState.voice.cooldownSeconds*1000
        busy.current=false;scheduleRef.current()
      })
    },delay)
  }

  useEffect(()=>{
    if(!('speechSynthesis' in window))return
    const read=()=>{
      systemVoices.current=speechSynthesis.getVoices()
      setVoices(systemVoices.current.map(item=>({id:item.voiceURI,name:item.name,lang:item.lang,local:item.localService})))
      setAvailable(Boolean(selectedVoice()))
    }
    read();speechSynthesis.addEventListener('voiceschanged',read)
    return()=>{speechSynthesis.removeEventListener('voiceschanged',read)}
  },[])

  useEffect(()=>{
    const enabled=Boolean(data&&centerOf(data).voice.enabled)
    if(enabled&&available){live.current=true;setArmed(true);setError('')}
    if(!enabled){live.current=false;setArmed(false);pending.current=[];if(timer.current){clearTimeout(timer.current);timer.current=null}cancelSpeech.current()}
  },[data?.agentCenter?.voice.enabled,available])

  useEffect(()=>{
    if(!data)return
    const state=centerOf(data),receipts=state.receipts,notifications=data.notifications
    if(!initialized.current){initialized.current=true;seenReceipts.current=new Set(receipts.map(item=>item.id));seenNotifications.current=new Set(notifications.map(item=>item.id));return}
    const additions:Announcement[]=[]
    for(const receipt of receipts)if(!seenReceipts.current.has(receipt.id)){seenReceipts.current.add(receipt.id);if(live.current&&eligibleSpeech(state,receipt))additions.push({id:receipt.id,priority:receipt.kind==='verified'?1:2,receipt})}
    for(const item of notifications)if(!seenNotifications.current.has(item.id)){seenNotifications.current.add(item.id);if(live.current&&eligibleNotificationSpeech(state,item,data.missions.find(m=>m.id===item.entityId)?.sessionId))additions.push({id:`notification:${item.id}`,priority:item.level==='error'?0:1,notification:item})}
    if(additions.length){
      const known=new Set(pending.current.map(item=>item.id));pending.current=[...pending.current,...additions.filter(item=>!known.has(item.id))].sort((a,b)=>a.priority-b.priority).slice(0,24)
      scheduleRef.current()
    }
  },[data?.agentCenter?.receipts,data?.notifications,data?.agentCenter?.voice.scope,data?.agentCenter?.voice.enabled])

  useEffect(()=>()=>{live.current=false;if(timer.current)clearTimeout(timer.current);cancelSpeech.current()},[])
  return {armed,available,speaking,error,voices,
    arm:()=>{if(!selectedVoice()){setError('未发现可用的系统语音，请先安装系统语音包');return}live.current=true;setArmed(true);setError('');scheduleRef.current()},
    stop:()=>{live.current=false;setArmed(false);pending.current=[];if(timer.current){clearTimeout(timer.current);timer.current=null}cancelSpeech.current()},
    test:async()=>{if(!selectedVoice())throw new Error('未发现可用的系统语音');live.current=true;setArmed(true);await speak('语音播报已就绪。',true)},
  }
}
