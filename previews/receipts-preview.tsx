/// <reference types="vite/client" />
// 虚构内存夹具；不创建真实会话、不发声、不写用户工作台。
import { useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { initialData, type AppData } from '../src/model/index'
import { BrainWorkbench as ActualBrainWorkbench } from '../src/features/mission/BrainWorkbench'
import { MemoryTrackingProvider } from './MemoryTrackingProvider'
import { collectReceipts, withMissionIdentities, type AgentSession } from '../src/features/mission/agent-center'
import '../src/styles/global.css'

function BrainWorkbench(props: ComponentProps<typeof ActualBrainWorkbench>) {
 return <MemoryTrackingProvider data={props.data} update={props.update}><ActualBrainWorkbench {...props} /></MemoryTrackingProvider>
}

const at=new Date().toISOString()
const blank=initialData('D:\\具名节点回执内存预览')
const base=withMissionIdentities(blank,{...blank,missions:[{id:'task-a',requestId:'request-a',sessionId:'main-a',title:'研究方案并形成四份资料',goal:'虚构验收样例',sceneId:'daily',directory:blank.scenes[0].directory,mode:'auto',status:'running',createdAt:at,updatedAt:at}]},at,()=> 'cloud-seed')
const baseSessions:AgentSession[]=[{sessionId:'main-a',running:true},...Array.from({length:4},(_,i)=>({sessionId:`worker-${i+1}`,parentSessionId:'main-a',origin:'subagent',running:true,updatedAt:i+1}))]
function Fixture(){
 const [sessions,setSessions]=useState(baseSessions)
 const [data,setData]=useState(()=>collectReceipts(base,baseSessions,baseSessions.map(s=>({sessionId:s.sessionId,mode:'continuable',events:[{type:'turn/start',seq:1,time:Date.now(),data:{}}]})),at))
 const [online,setOnline]=useState(true),[selected,setSelected]=useState('main-a'),[message,setMessage]=useState('')
 const update=(fn:(s:AppData)=>AppData)=>setData(s=>withMissionIdentities(s,fn(s)))
 const returned=()=>{const next=sessions.map(s=>s.sessionId==='worker-1'?{...s,running:false}:s);setSessions(next);setData(s=>collectReceipts(s,next,[{sessionId:'worker-1',events:[{type:'assistant/message',seq:2,time:Date.now(),data:{message:{content:[{type:'text',text:'已核对3份公开资料，待主控整合。'}]}}},{type:'turn/end',seq:3,time:Date.now(),data:{reason:{kind:'completed'}}}]}]))}
 return <><header style={{height:52,display:'flex',alignItems:'center',gap:14,padding:'0 15px',fontSize:11,background:'var(--panel)'}}><strong>具名节点与回执 · 虚构内存夹具</strong><button onClick={returned}>分支01返回</button><button onClick={()=>update(s=>({...s,missions:s.missions.map(m=>({...m,status:'verify',verification:{status:'pass',checkedAt:new Date().toISOString(),summary:'样例产物核验通过',files:[]}}))}))}>主控核验通过</button><button onClick={()=>setOnline(v=>!v)}>{online?'模拟断连':'恢复连接'}</button><button onClick={()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='light'?'dark':'light'}}>切换主题</button><output id="selected-session">选择 {selected}</output></header><main style={{height:'calc(100vh - 52px)'}}><BrainWorkbench data={data} scene={data.scenes[0]} engine={{status:online?'running':'stopped',connected:online}} sessions={sessions} update={update} report={setMessage} onOpen={()=>{}} initialSessionId={selected} onSessionChange={setSelected} receiptSpeech={{available:false,armed:false,speaking:false,error:'此夹具不发声',voices:[],arm:()=>{},stop:()=>{},test:async()=>{}}}/></main>{message&&<output style={{position:'fixed',bottom:0,left:5,fontSize:10}}>{message}</output>}</>
}
const root=createRoot(document.getElementById('root')!);root.render(<Fixture/>);import.meta.hot?.dispose(()=>root.unmount())
