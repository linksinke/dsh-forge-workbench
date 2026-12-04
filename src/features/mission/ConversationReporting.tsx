import type { AppData } from '@/model'
import { centerOf } from './agent-center'
import { reportRule, type ConversationReportRule } from './report-routing'
import './reporting.css'

export function ConversationReporting({ data, sessionId, update }: { data: AppData; sessionId: string; update?: (fn: (data: AppData) => AppData) => void }) {
  if (!sessionId || !update) return null
  const state = centerOf(data), rule = reportRule(state, sessionId)
  const change = (patch: Partial<ConversationReportRule>) => update(source => {
    const center = centerOf(source), previous = reportRule(center, sessionId)
    const own = center.reporting?.find(item => item.sessionId === sessionId)
    const next = { ...previous, ...patch, sessionId, since: patch.since || own?.since || new Date().toISOString() }
    return { ...source, agentCenter: { ...center, reporting: [...(center.reporting || []).filter(item => item.sessionId !== sessionId), next] } }
  })
  return <div className="conversation-reporting">
    <label>上报命令台<select aria-label="当前对话上报范围" value={rule.scope} onChange={event => change({ scope: event.target.value as ConversationReportRule['scope'], since: new Date().toISOString() })}><option value="off">不上报</option><option value="important">仅异常与待处理</option><option value="results">结果与重要消息</option><option value="all">全部回执</option></select></label>
    <label title="同时受全局语音开关与播报范围控制"><input type="checkbox" disabled={rule.scope === 'off'} checked={rule.voice} onChange={event => change({ voice: event.target.checked })}/>允许播报</label>
  </div>
}
