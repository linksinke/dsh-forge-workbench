import { eligibleSpeech, type AgentCenterState, type AgentReceipt } from './agent-center.ts'

/** reserve成功后才发声，失败/重启不自动重播：保证最多尝试一次，不宣称音频恰好一次。 */
export async function deliverReceiptSpeech(state:AgentCenterState, receipts:AgentReceipt[], driver:{reserve:(ids:string[])=>Promise<void>;speak:(text:string)=>Promise<void>;settle:(ids:string[],error?:string)=>void}) {
  const selected=receipts.filter(r=>eligibleSpeech(state,r)).slice(0,8)
  if(!selected.length)return
  const ids=selected.map(r=>r.id)
  await driver.reserve(ids)
  try {
    await driver.speak(receiptSpeechText(state,selected))
    driver.settle(ids)
  } catch(error) {driver.settle(ids,String(error));throw error}
}

export function receiptSpeechText(state:AgentCenterState,receipts:AgentReceipt[]) {
  const groups=new Map<string,AgentReceipt[]>()
  for(const receipt of receipts){const key=`${receipt.missionId||receipt.sessionId}:${receipt.kind}`;groups.set(key,[...(groups.get(key)||[]),receipt])}
  return [...groups.values()].map(group=>{
    const task=state.tasks.find(t=>t.missionId===group[0].missionId)
    const names=group.slice(0,4).map(r=>state.agents.find(a=>a.sessionId===r.sessionId)?.name.split('·').at(-1)||'工作节点').join('、')
    const result=group[0].kind==='failed'?'执行异常，请查看对话':group[0].kind==='waiting'?'等待你处理':group[0].kind==='verified'?'产物已核验通过':task?'本轮执行已结束，产物待核验':'本轮回复已完成'
    return `${task?`任务 ${task.code.split('-').at(-1)}，`:''}${names}${group.length>4?`等${group.length}个节点`:''}，${result}。`
  }).join(' ')
}
