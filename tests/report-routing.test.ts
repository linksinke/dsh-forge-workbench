import test from 'node:test'
import assert from 'node:assert/strict'
import { centerOf, collectReceipts, eligibleSpeech } from '../src/features/mission/agent-center.ts'
import { initialData } from '../src/model/index.ts'
import { reportRule, reportsToConsole, validateReportRules } from '../src/features/mission/report-routing.ts'
import { eligibleNotificationSpeech } from '../src/features/mission/useReceiptSpeech.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const time='2026-12-04T01:00:00.000Z'
const receipt={id:'r',sessionId:'chat',kind:'ended',summary:'结束',createdAt:time,source:'engine' as const}

test('普通对话默认隔离，结果/重要/全部范围独立，历史不补报',()=>{
  const state=centerOf(initialData(TEST_PATHS.root))
  assert.equal(reportsToConsole(state,receipt),false)
  state.reporting=[{sessionId:'chat',scope:'important',voice:true,since:time}]
  assert.equal(reportsToConsole(state,receipt),false)
  assert.equal(reportsToConsole(state,{...receipt,kind:'failed'}),true)
  state.reporting[0].scope='results'
  assert.equal(reportsToConsole(state,receipt),true)
  assert.equal(reportsToConsole(state,{...receipt,kind:'progress'}),false)
  state.reporting[0].scope='all'
  assert.equal(reportsToConsole(state,{...receipt,kind:'progress'}),true)
  assert.equal(reportsToConsole(state,{...receipt,replayed:true}),false)
  assert.equal(reportsToConsole(state,{...receipt,createdAt:'2026-12-03T00:00:00Z'}),false)
})

test('分支继承主控隔离与静音，可单独覆盖，父子环不死循环',()=>{
  const state=centerOf(initialData(TEST_PATHS.root))
  state.agents=[{sessionId:'chat',parentSessionId:'parent',role:'branch',ordinal:1,status:'idle',name:'分支'},{sessionId:'parent',role:'conversation',ordinal:0,status:'idle',name:'主控'}]
  state.reporting=[{sessionId:'parent',scope:'results',voice:false,since:time}]
  assert.equal(reportsToConsole(state,receipt),true)
  assert.equal(reportRule(state,'chat').voice,false)
  state.reporting.push({sessionId:'chat',scope:'off',voice:true,since:time})
  assert.equal(reportsToConsole(state,receipt),false)
  state.reporting=[];state.agents[1].parentSessionId='chat'
  assert.equal(reportRule(state,'chat').scope,'off')
})

test('上报允许不等于播报，收件/语音/全局开关分别生效，任务通知也遵守隔离',()=>{
  const state=centerOf(initialData(TEST_PATHS.root))
  state.agents=[{sessionId:'chat',role:'conversation',ordinal:1,status:'ended',name:'对话'}]
  state.reporting=[{sessionId:'chat',scope:'results',voice:false,since:time}]
  state.voice.enabled=true
  assert.equal(eligibleSpeech(state,receipt),false)
  state.reporting[0].voice=true
  assert.equal(eligibleSpeech(state,receipt),true)
  const notification={id:'n',kind:'mission' as const,entityId:'m',sceneId:'daily',event:'failed',title:'异常',detail:'异常',createdAt:time,level:'error' as const,read:false}
  assert.equal(eligibleNotificationSpeech(state,notification,'chat'),true)
  state.reporting[0].scope='off'
  assert.equal(eligibleNotificationSpeech(state,notification,'chat'),false)
  assert.equal(eligibleNotificationSpeech(state,{...notification,sessionId:'chat'},'other-main'),false)
  assert.equal(eligibleSpeech(state,receipt),false)
})

test('结束回执带同一轮真实答复摘要，重复采集不复制，旧轮回复不串入',()=>{
  const data=initialData(TEST_PATHS.root)
  const events=[{seq:1,type:'assistant/message',time:Date.parse(time),data:{message:{content:[{type:'text',text:'旧轮答复'}]}}},{seq:2,type:'turn/start',time:Date.parse(time),data:{}},{seq:3,type:'assistant/message',time:Date.parse(time),data:{message:{content:[{type:'text',text:'真实结果'}]}}},{seq:4,type:'turn/end',time:Date.parse(time),data:{reason:{kind:'completed'}}}]
  const collected=collectReceipts(data,[{sessionId:'chat',running:false}],[{sessionId:'chat',events}],time)
  const ended=collected.agentCenter!.receipts.find(r=>r.kind==='ended')!
  assert.match(ended.summary,/真实结果/);assert.doesNotMatch(ended.summary,/旧轮答复/)
  assert.equal(collectReceipts(collected,[{sessionId:'chat',running:false}],[{sessionId:'chat',events}],time),collected)
})

test('对话规则重复身份、无效范围及无效起点拒绝恢复',()=>{
  const rule={sessionId:'s',scope:'off',voice:false,since:time}
  assert.deepEqual(validateReportRules(undefined),[])
  assert.throws(()=>validateReportRules([rule,rule]),/损坏/)
  assert.throws(()=>validateReportRules([{...rule,since:'bad'}]),/损坏/)
})
