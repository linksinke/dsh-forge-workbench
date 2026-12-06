import test from 'node:test'
import assert from 'node:assert/strict'
import { hydrate, initialData, type Mission } from '../src/model/index.ts'
import { agentAddress, agentPrompt, centerOf, collectReceipts, eligibleSpeech, registerAgents, validateAgentCenter, withMissionIdentities, type AgentSession } from '../src/features/mission/agent-center.ts'
import { deliverReceiptSpeech } from '../src/features/mission/receipt-speech.ts'
import { eligibleNotificationSpeech } from '../src/features/mission/useReceiptSpeech.ts'
import { placeSpatialLabels } from '../src/features/mission/neural-labels.ts'
import { buildNeuralGraph } from '../src/features/mission/neural-graph.ts'
import { wireEvent } from './fixtures/events.ts'
import { TEST_PATHS } from './fixtures/paths.ts'
const time='2026-12-03T01:00:00.000Z'
const mission=(id:string,createdAt=time):Mission=>({id,sessionId:`main-${id}`,requestId:`request-${id}`,title:'研究资料',goal:'形成可验证结论',sceneId:'daily',directory:TEST_PATHS.root,mode:'auto',status:'running',createdAt,updatedAt:createdAt})
function fixture(){const empty=initialData(TEST_PATHS.root);return withMissionIdentities(empty,{...empty,missions:[mission('a')]},time,()=> 'seed')}
const sessions:AgentSession[]=[{sessionId:'main-a',running:true},...Array.from({length:4},(_,i)=>({sessionId:`child-${i}`,parentSessionId:'main-a',origin:'subagent',running:true,updatedAt:i+1}))]
const event=(type:string,seq:number,data:Record<string,unknown>={})=>wireEvent(type,seq,data,time)

test('任务按上海日期发流水号，分支同前缀01-04，重排/重载不改名，不删除回收编号',()=>{
  let data=fixture();assert.equal(data.missions[0].taskCode,'DSH-20261203-0001')
  data={...data,agentCenter:registerAgents(data,sessions,()=> 'seed')}
  const names=centerOf(data).agents.filter(a=>a.role==='branch').map(a=>a.name)
  assert.deepEqual(names.map(n=>n.slice(-2)),['01','02','03','04'])
  assert.ok(names.every(n=>n.startsWith('DSH-20261203-0001·')))
  assert.deepEqual(registerAgents(data,[...sessions].reverse()).agents,centerOf(data).agents)
  const loaded=hydrate(JSON.parse(JSON.stringify(data)),TEST_PATHS.movedRoot)
  assert.deepEqual(centerOf(loaded).agents,centerOf(data).agents)
  const removed={...data,missions:[]};const next=withMissionIdentities(removed,{...removed,missions:[mission('b')]},time,()=> 'other')
  assert.equal(next.missions[0].taskCode,'DSH-20261203-0002')
  const nextDay=withMissionIdentities(next,{...next,missions:[...next.missions,mission('c','2026-12-03T16:00:01Z')]},time)
  assert.equal(nextDay.missions[1].taskCode,'DSH-20261204-0001')
})

test('普通fork不冒充分支，迟到父节点补归属，拒绝篡改身份配置',()=>{
  const data=fixture();const all=registerAgents(data,[...sessions,{sessionId:'fork',parentSessionId:'main-a',origin:'fork',running:false}])
  assert.equal(all.agents.find(a=>a.sessionId==='fork')?.role,'conversation')
  let orphan={...initialData(TEST_PATHS.root),agentCenter:registerAgents(initialData(TEST_PATHS.root),[{sessionId:'orphan',parentSessionId:'main-a',origin:'subagent',running:false}])}
  orphan={...orphan,missions:data.missions,agentCenter:{...all,agents:[...all.agents,...centerOf(orphan).agents]}}
  assert.equal(registerAgents(orphan,[{sessionId:'orphan',parentSessionId:'main-a',origin:'subagent',running:true}]).agents.find(a=>a.sessionId==='orphan')?.role,'branch')
  assert.throws(()=>validateAgentCenter({...all,voice:{enabled:'yes'}}))
  assert.throws(()=>validateAgentCenter({...all,agents:[...all.agents,all.agents[0]]}))
})

test('官方事件按序收集且幂等，空闲不等于完成，真实结束产生分支通知',()=>{
  let data=fixture()
  const reads=[{sessionId:'child-0',events:[event('turn/end',3,{reason:{kind:'completed'}}),event('turn/start',1),event('assistant/message',2,{message:{content:[{type:'text',text:'已检索3份资料'}]}})]}]
  const snapshot=sessions.map(s=>s.sessionId==='child-0'?{...s,running:false}:s)
  data=collectReceipts(data,snapshot,reads,time,0)
  assert.equal(centerOf(data).agents.find(a=>a.sessionId==='child-0')?.status,'ended')
  assert.equal(data.notifications.filter(n=>n.event==='branch-ended').length,1)
  assert.equal(centerOf(data).receipts.length,3)
  const repeat=collectReceipts(data,snapshot,reads,'2026-12-03T02:00:00Z',0)
  assert.equal(repeat,data)
  const idle=collectReceipts(data,snapshot.map(s=>({...s,running:false})),[],time)
  assert.equal(centerOf(idle).agents.find(a=>a.sessionId==='child-1')?.status,'unknown')
  const failed=collectReceipts(data,snapshot,[{sessionId:'child-0',error:'连接中断'}],time)
  assert.equal(centerOf(failed).agents.find(a=>a.sessionId==='child-0')?.status,'unknown')
})

test('旧回执不触发语音或新通知，历史缺口显式保留；新一轮运行胜过旧结束',()=>{
  let data=fixture();data=collectReceipts(data,sessions,[{sessionId:'child-0',events:[event('turn/end',9,{reason:{kind:'completed'}})],hasMore:true}],time,Date.parse(time)+1)
  const c=centerOf(data),agent=c.agents.find(a=>a.sessionId==='child-0')!
  assert.equal(agent.status,'running');assert.equal(agent.historyGap,true)
  assert.equal(c.receipts[0].replayed,true);assert.equal(data.notifications.length,0)
  c.voice.enabled=true;c.voice.scope='all';assert.equal(eligibleSpeech(c,c.receipts[0]),false)
})

test('子节点读写使用官方地址/续聊接口，一次性和未知模式禁止普通会话投递',()=>{
  const agent={sessionId:'c',name:'分支',parentSessionId:'main',mode:'continuable' as const,role:'branch' as const,ordinal:1,status:'idle' as const}
  assert.deepEqual(agentAddress(agent),{kind:'subagent',parentSessionId:'main',childSessionId:'c',mode:'continuable'})
  const request=agentPrompt(agent,'retry-id','继续核对')
  assert.equal(request.method,'subagents/prompt');assert.equal(request.args.request.requestId,'retry-id')
  for(const mode of ['one-shot','unknown'] as const)assert.throws(()=>agentPrompt({...agent,mode},'x','继续'))
})

test('主控产物核验不会冒充所有分支完成，仍在工作的关联场景保持运行',()=>{
  let data=fixture();data={...data,agentCenter:registerAgents(data,sessions)}
  const updated={...data,missions:data.missions.map(m=>({...m,status:'verify' as const,verification:{status:'pass' as const,checkedAt:time,summary:'产物通过',files:[]}}))}
  data=withMissionIdentities(data,updated,time)
  assert.equal(centerOf(data).receipts[0].kind,'verified')
  assert.equal(buildNeuralGraph(data,sessions,{status:'running',connected:true}).nodes.find(n=>n.id==='scene:daily')?.activity,'working')
})

test('完成播报先落预留，已预留/失败不自动重播，异常保留回执，逐任务静音',async()=>{
  let data=collectReceipts(fixture(),sessions.map(s=>({...s,running:false})),[{sessionId:'child-0',events:[event('turn/end',1,{reason:{kind:'completed'}})]}],time)
  const state=centerOf(data);state.voice={...state.voice,enabled:true,scope:'all',mutedTasks:[]};const receipt=state.receipts[0]
  const order:string[]=[]
  const driver={reserve:async(ids:string[])=>{order.push('reserve');state.deliveries.push(...ids.map(receiptId=>({receiptId,status:'reserved' as const,at:time})))},speak:async(text:string)=>{order.push('speak');assert.ok(text.includes('产物待核验'))},settle:()=>{order.push('settle')}}
  await deliverReceiptSpeech(state,[receipt],driver);assert.deepEqual(order,['reserve','speak','settle'])
  await deliverReceiptSpeech(state,[receipt],driver);assert.equal(order.length,3)
  state.deliveries=[];state.voice.mutedTasks=['a'];assert.equal(eligibleSpeech(state,receipt),false)
  state.voice.mutedTasks=[]
  await assert.rejects(deliverReceiptSpeech(state,[receipt],{...driver,reserve:async()=>{throw new Error('保存失败')},speak:async()=>{assert.fail('未持久化不能发声')}}))
    let failure=''
    await assert.rejects(deliverReceiptSpeech(state,[receipt],{...driver,speak:async()=>{throw new Error('本地语音失败')},settle:(_ids,error)=>{failure=error||''}}))
    assert.match(failure,/本地语音失败/)
    assert.equal(state.receipts.length,1)
})

test('旧语音配置平滑迁移，重要通知与完成任务按范围筛选且不会重播',()=>{
  const old=centerOf(fixture());const migrated=validateAgentCenter({...old,voice:{enabled:true,scope:'task',mutedTasks:[]}})
  assert.equal(migrated.voice.scope,'completed');assert.equal(migrated.voice.cooldownSeconds,10);assert.equal(migrated.voice.volume,.8)
  const item=(event:string,level:'info'|'warning'|'error'|'success'='info')=>({id:event,event,kind:'task' as const,entityId:'a',sceneId:'daily',title:event,detail:'研究资料',level,createdAt:time,read:false})
  assert.equal(eligibleNotificationSpeech(migrated,item('doing')),false)
  assert.equal(eligibleNotificationSpeech(migrated,item('done','success')),true)
  assert.equal(eligibleNotificationSpeech({...migrated,voice:{...migrated.voice,scope:'important'}},item('done','success')),false)
  assert.equal(eligibleNotificationSpeech({...migrated,voice:{...migrated.voice,scope:'important'}},item('input','warning')),true)
  migrated.deliveries.push({receiptId:'notification:input',status:'reserved',at:time})
  assert.equal(eligibleNotificationSpeech(migrated,item('input','warning')),false)
})

test('普通会话默认不上报，授权上报后播报回复，任务主控仍等待产物核验',()=>{
  const data=fixture(),state=centerOf(data);state.voice={...state.voice,enabled:true,scope:'completed'}
  const ended={id:'chat-ended',sessionId:'chat',kind:'ended',summary:'本轮结束',createdAt:time,source:'engine' as const}
  state.agents.push({sessionId:'chat',name:'DSH-CHAT·听澜01',role:'conversation',ordinal:1,status:'ended'})
  assert.equal(eligibleSpeech(state,ended),false)
  state.reporting=[{sessionId:'chat',scope:'results',voice:true,since:'2026-12-02T01:00:00Z'}]
  assert.equal(eligibleSpeech(state,ended),true)
  assert.equal(eligibleSpeech(state,{...ended,id:'main-ended',sessionId:'main-a'}),false)
})

test('相邻具名节点标签在窄栏可读且不改变输入位置',()=>{
  const labels=Array.from({length:6},(_,i)=>({id:`n${i}`,x:225+i,y:180+i,width:105,height:30,priority:i}))
  const before=JSON.stringify(labels),positions=placeSpatialLabels(labels,470,500)
  for(const a of labels) {
    const p=positions.get(a.id)!;assert.ok(p.x>=a.width/2&&p.x<=470-a.width/2&&p.y>=0&&p.y+a.height<=500)
    for(const b of labels.filter(b=>b.id>a.id)) {const q=positions.get(b.id)!;assert.ok(Math.abs(p.x-q.x)>=(a.width+b.width)/2||Math.abs(p.y-q.y)>=30)}
  }
  assert.equal(JSON.stringify(labels),before)
})
