export interface WireEvent { type: string; seq: number; time: number; data: Record<string, unknown>; surfaceOp?: unknown }
export interface ConversationState { events: WireEvent[]; live: string; attempt?: string; nextIndex: number; cursor: number; error?: string }
export const emptyConversation = (): ConversationState => ({ events: [], live: '', nextIndex: 0, cursor: 0 })
export function applyFrame(state: ConversationState, raw: unknown): ConversationState {
  if (!raw || typeof raw !== 'object') return state
  const value = raw as Record<string, unknown>
  if (value.type === 'snapshot') {
    const records = (value.records || []) as { event: WireEvent }[]
    const baseline = value.assistantStream as { activeAttempt?: { attemptId: string; nextIndex: number; stream: { type: string; text?: string; texts?: string[]; chunk?: { type: string; text?: string } }[] } } | undefined
    const attempt = baseline?.activeAttempt
    const live = attempt?.stream.map(record => {
      if (record.type === 'text-chunks') return record.texts?.join('') || ''
      if (record.type === 'chunk' && record.chunk?.type === 'text-delta') return record.chunk.text || ''
      return record.type === 'text-delta' ? record.text || '' : ''
    }).join('') || ''
    return { events: records.map(r => r.event).filter(Boolean).sort((a, b) => a.seq - b.seq), live, attempt: attempt?.attemptId, nextIndex: attempt?.nextIndex || 0, cursor: Number(value.cursor) }
  }
  if (value.type === 'event') {
    const event = value.event as WireEvent
    if (!event || event.seq <= state.cursor) return state
    return { ...state, cursor: event.seq, events: [...state.events, event] }
  }
  if (value.type === 'assistant-stream') {
    const frame = value.frame as Record<string, unknown>
    if (frame.type === 'start') return { ...state, live: '', attempt: String(frame.attemptId), nextIndex: 0 }
    if (frame.attemptId !== state.attempt) return state
    if (frame.type === 'chunk') {
      const index = Number(frame.index)
      if (index < state.nextIndex) return state
      if (index !== state.nextIndex) return { ...state, error: '事件流出现缺口，请重新打开当前会话恢复快照。' }
      const chunk = frame.chunk as { type?: string; text?: string }
      return { ...state, nextIndex: index + 1, live: state.live + (chunk?.type === 'text-delta' ? chunk.text || '' : '') }
    }
    if (frame.type === 'end') return { ...state, live: '', attempt: undefined }
  }
  if (value.type === 'error') {
    const error = value.error as { message?: string } | undefined
    return { ...state, error: String(value.message || error?.message || '连接中断') }
  }
  return state
}

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => {
    if (!part || typeof part !== 'object') return ''
    if (part.type === 'text') return String(part.text || '')
    if (part.type === 'tool-call') return `[工具 ${part.name || part.toolName || ''}]`
    if (part.type === 'tool-result') return contentText(part.content)
    return ''
  }).filter(Boolean).join('\n')
}

export function eventMessage(event: WireEvent): { role: string; text: string; id: string } | null {
  if (event.type === 'user/message') {
    const data = event.data
    const source = data.source as { kind?: string } | undefined
    if (source?.kind && source.kind !== 'user') return null
    if (event.surfaceOp && typeof event.surfaceOp === 'object') return null
    return { role: 'user', text: contentText(data.content), id: String(data.id || event.seq) }
  }
  if (event.type === 'assistant/message') {
    const message = event.data.message as { id?: string; content?: unknown } | undefined
    return { role: 'assistant', text: contentText(message?.content), id: message?.id || String(event.seq) }
  }
  if (event.type === 'tool/call') return { role: 'tool', text: `调用工具 ${String(event.data.name || '')}\n\n${String(event.data.arguments || '').slice(0, 3000)}`, id: String(event.seq) }
  if (event.type === 'tool/result') {
    const message = event.data.message as { content?: unknown; isError?: boolean } | undefined
    return { role: message?.isError ? 'error' : 'tool', text: contentText(message?.content || event.data.content) || '工具执行结果已记录', id: String(event.seq) }
  }
  if (event.type === 'turn/end') {
    const reason = event.data.reason as { kind?: string; error?: unknown } | undefined
    const failure = reason?.error || event.data.error || event.data.failure
    if (failure) return { role: 'error', text: typeof failure === 'string' ? failure : JSON.stringify(failure), id: String(event.seq) }
  }
  return null
}
