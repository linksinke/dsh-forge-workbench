import { useEffect, useRef } from 'react'
import type { AppData, EngineStatus } from '@/model'
import { native, rpc } from '@/lib/native'
import { agentAddress, collectReceipts, registerAgents, type AgentObservation, type AgentSession } from './agent-center'
import { readProjectionBatch } from './brain-monitor'
import type { WireEvent } from '../chat/conversation'
import { reportRule } from './report-routing'

/** 每轮至多24个目标节点/并发3，只读真实会话，不创建智能体。 */
export function useAgentCollector(data: AppData | undefined, sessions: AgentSession[], engine: EngineStatus, update: (change:(s:AppData)=>AppData)=>void) {
  const current=useRef(data);current.current=data
  const started=useRef(Date.now()), cursor=useRef(0), busy=useRef(false)
  useEffect(()=>{
    if(!native||engine.status!=='running'||engine.connected===false||!current.current||busy.current)return
    let cancelled=false
    busy.current=true
    const center=registerAgents(current.current,sessions)
    const eligible=center.agents.filter(a=>(a.missionId&&current.current!.missions.some(m=>m.id===a.missionId)||reportRule(center,a.sessionId).scope!=='off')&&sessions.some(s=>s.sessionId===a.sessionId&&(s.running||a.error||!a.observedAt||a.status==='unknown'||(s.updatedAt||0)>Date.parse(a.observedAt))))
    const targets=Array.from({length:Math.min(24,eligible.length)},(_,i)=>eligible[(cursor.current+i)%eligible.length])
    cursor.current+=targets.length
    void readProjectionBatch(targets.map(a=>a.sessionId),async id=>{
      const agent=targets.find(a=>a.sessionId===id)!
      const [events,projection]=await Promise.all([
        rpc<{records:{event:WireEvent}[];hasMore:boolean}>('session/events',{request:{address:agentAddress(agent),maxMessages:100}}),
        agent.parentSessionId&&agent.mode==='unknown' ? rpc<{values:{subagent?:{mode?:string}}}>('session/projections',{request:{sessionId:id}}).catch(()=>undefined) : Promise.resolve(undefined),
      ])
      return {...events,mode:projection?.values.subagent?.mode}
    },3,()=>!cancelled).then(results=>{
      if(cancelled)return
      const observations:AgentObservation[]=results.map(item=>({sessionId:item.id,error:item.error,events:item.value?.records.map(r=>r.event),hasMore:item.value?.hasMore,mode:item.value?.mode==='continuable'||item.value?.mode==='one-shot'?item.value.mode:undefined}))
      update(state=>collectReceipts(state,sessions,observations,new Date().toISOString(),started.current))
    }).finally(()=>{busy.current=false})
    return()=>{cancelled=true}
  },[sessions,engine.status,engine.generation,engine.connected,update,data?.agentCenter?.reporting])
}
