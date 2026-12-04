import type { AgentCenterState, AgentReceipt } from './agent-center.ts'

export interface ConversationReportRule { sessionId: string; scope: 'off' | 'important' | 'results' | 'all'; voice: boolean; since: string }
export function reportRule(state: AgentCenterState, sessionId: string): ConversationReportRule {
  let id: string | undefined = sessionId
  const visited = new Set<string>()
  while (id && !visited.has(id)) {
    visited.add(id)
    const rule = state.reporting?.find(item => item.sessionId === id)
    if (rule) return rule
    id = state.agents.find(item => item.sessionId === id)?.parentSessionId
  }
  return { sessionId, scope: state.agents.find(item => item.sessionId === sessionId)?.missionId ? 'results' : 'off', voice: true, since: '' }
}
export function reportsToConsole(state: AgentCenterState, receipt: AgentReceipt) {
  const rule = reportRule(state, receipt.sessionId)
  if (rule.scope === 'off' || receipt.replayed || rule.since && Date.parse(receipt.createdAt) < Date.parse(rule.since)) return false
  if (['waiting', 'failed', 'cancelled'].includes(receipt.kind)) return true
  return rule.scope === 'all' || rule.scope === 'results' && ['ended', 'verified'].includes(receipt.kind)
}
export function validateReportRules(value: unknown): ConversationReportRule[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(v => !v || typeof v.sessionId !== 'string' || !v.sessionId || !['off','important','results','all'].includes(v.scope) || typeof v.voice !== 'boolean' || typeof v.since !== 'string' || !Number.isFinite(Date.parse(v.since))) || new Set(value.map(v => v.sessionId)).size !== value.length) throw new Error('对话上报配置损坏，原数据已保留')
  return value
}
