export interface PendingInput { id: string; text: string }
export interface ChatInput { text: string; pending?: PendingInput }
export type ChatInputs = Record<string, ChatInput>
export interface DeliveryIdentity { sessionId: string; requestId: string; text: string; phase: string }
/** An intentional repeat after acceptance is a new message; an uncertain retry isn't. */
export function outgoingInput(sessionId: string, text: string, messages: DeliveryIdentity[], pending: PendingInput | undefined, newId: () => string): PendingInput {
  const stored = messages.find(m => m.sessionId === sessionId && m.text === text && ['saved', 'uncertain'].includes(m.phase))
  if (stored) return { id: stored.requestId, text: stored.text }
  const tracked = pending && messages.find(m => m.sessionId === sessionId && m.requestId === pending.id)
  if (pending?.text === text && (!tracked || ['saved', 'uncertain'].includes(tracked.phase))) return pending
  return { id: newId(), text }
}
export type InputAction =
  | { type: 'edit'; sessionId: string; text: string }
  | { type: 'submit'; sessionId: string; pending: PendingInput }
  | { type: 'accepted'; sessionId: string; text: string }
  | { type: 'confirmed'; sessionId: string; requestId: string }

/** 草稿和待确认请求按官方 sessionId 隔离，异步回复只更新原会话。 */
export function chatInputs(state: ChatInputs, action: InputAction): ChatInputs {
  const previous = state[action.sessionId] || { text: '' }
  if (action.type === 'confirmed' && previous.pending?.id !== action.requestId) return state
  if (action.type === 'accepted' && previous.text.trim() !== action.text) return state
  const next = action.type === 'edit' ? { ...previous, text: action.text }
    : action.type === 'submit' ? { ...previous, pending: action.pending }
    : action.type === 'accepted' ? { ...previous, text: '' }
    : { ...previous, pending: undefined }
  return { ...state, [action.sessionId]: next }
}

/** 重连快照也能核对已受理输入，防止切换回来后重复展示“等待确认”。 */
export function confirmedRequests(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return []
  const frame = raw as Record<string, unknown>
  const events = frame.type === 'event' ? [frame.event] : frame.type === 'snapshot' && Array.isArray(frame.records)
    ? frame.records.map(record => record?.event) : []
  return events.flatMap(event => {
    const source = event?.data?.source
    return event?.type === 'user/message' && source?.kind === 'user' && typeof source.rpcId === 'string' ? [source.rpcId] : []
  })
}
