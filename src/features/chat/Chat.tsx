import { useEffect, useReducer, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUp, Check, ChevronDown, CircleStop, LoaderCircle, MessageSquare, Plus, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react'
import { Button, Empty } from '@/components/ui'
import { call, rpc, subscribe } from '@/lib/native'
import { uid, type Scene, type EngineStatus } from '@/model'
import { applyFrame, emptyConversation, eventMessage } from './conversation'
import { chatInputs, confirmedRequests, outgoingInput } from './chat-inputs'
import { agentAddress, agentPrompt, type NamedAgent } from '@/features/mission/agent-center'
import { useTracking } from '@/features/mission/WorkTracking'
import { messageKey, observeLedger } from '@/features/mission/work-ledger'

interface Session { sessionId: string; running: boolean; cwd?: string; projections?: { values: Record<string, unknown> } }
interface Catalog { default: { provider: string; model: string }; groups: { id: string; name: string; models: { id: string; name: string }[] }[] }
interface Approval { eventId: string; event: string; agentId: string; request: Record<string, unknown> }
function titleOf(session: Session) { const value = session.projections?.values; return String(value?.title || value?.name || `会话 ${session.sessionId.slice(0, 8)}`) }

export function ChatPage({ scene, engine, report, initialSessionId = '', embedded = false, onSessionChange, agent }: { scene: Scene; engine: EngineStatus; report: (s: string) => void; initialSessionId?: string; embedded?: boolean; agent?: NamedAgent; onSessionChange?: (id: string) => void }) {
  const tracking = useTracking()
  const currentScene = useRef(scene.id); currentScene.current = scene.id
  const [sessions, setSessions] = useState<Session[]>([])
  const [sessionId, setSessionId] = useState(initialSessionId)
  const selectedAgent=agent?.sessionId===sessionId?agent:undefined
  const readOnlyChild=Boolean(selectedAgent?.parentSessionId&&selectedAgent.mode!=='continuable')
  const [conversation, setConversation] = useState(emptyConversation)
  const [inputs, dispatchInput] = useReducer(chatInputs, {})
  const text = inputs[sessionId]?.text || ''
  const pending = inputs[sessionId]?.pending
  const setText = (text: string) => dispatchInput({ type: 'edit', sessionId, text })
  const [sending, setSending] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>()
  const [model, setModel] = useState('')
  const [approvals, setApprovals] = useState<Approval[]>([])
  const clientId = useRef('')
  const [status, setStatus] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const tail = useRef<HTMLDivElement>(null)
  useEffect(() => { if (initialSessionId) setSessionId(initialSessionId) }, [initialSessionId])
  const refresh = async () => {
    const result = await rpc<{ items: Session[] }>('session/list', { _request: {} })
    setSessions(result.items)
  }
  useEffect(() => {
    if (engine.status !== 'running') return
    const reload = () => {
      setRefreshKey(key => key + 1)
      void refresh().catch(error => setStatus(String(error)))
    }
    window.addEventListener('forge:refresh-conversation', reload)
    return () => window.removeEventListener('forge:refresh-conversation', reload)
  }, [engine.status])

  useEffect(() => {
    if (engine.status !== 'running') return
    void refresh().catch(e => setStatus(String(e)))
    void rpc<Catalog>('session/modelCatalog').then(setCatalog).catch(e => setStatus(String(e)))
    let cancelled = false
    let dispose: (() => void) | undefined
    void subscribe('$events', {}, raw => {
      const event = raw as Record<string, unknown>
      if (event.type === 'ready') clientId.current = String(event.clientId)
      if (event.type === 'waterfall') setApprovals(list => [...list.filter(a => a.eventId !== event.eventId), event as unknown as Approval])
      if (event.type === 'cancel') setApprovals(list => list.filter(a => a.eventId !== event.eventId))
    }).then(fn => { if (cancelled) fn(); else dispose = fn }).catch(e => setStatus(String(e)))
    return () => { cancelled = true; dispose?.(); clientId.current = ''; setApprovals([]) }
  }, [engine.status])

  useEffect(() => {
    if (!sessionId || !catalog || engine.status !== 'running') { setModel(''); return }
    let cancelled = false
    void rpc<{ values: Record<string, unknown> } | null>('session/projections', { request: { sessionId } }).then(value => {
      const selection = value?.values.modelSelection as { next?: { provider: string; model: string } | null } | undefined
      const actual = selection?.next || catalog.default
      if (!cancelled) setModel(`${actual.provider}|||${actual.model}`)
    }).catch(error => { if (!cancelled) { setModel(''); setStatus(`模型状态读取失败 ${String(error)}`) } })
    return () => { cancelled = true }
  }, [sessionId, catalog, engine.status, refreshKey])

  useEffect(() => {
    if (!sessionId || engine.status !== 'running') return
    let cancelled = false
    let dispose: (() => void) | undefined
    setConversation(emptyConversation())
    setStatus('正在读取会话')
    void subscribe('session/follow', { request: { address: selectedAgent?agentAddress(selectedAgent):{ kind: 'session', sessionId }, assistantStream: true, maxMessages: 100 } }, raw => {
      if (cancelled) return
      setConversation(state => applyFrame(state, raw))
      const frame = raw as Record<string, unknown>
      for (const requestId of confirmedRequests(raw)) dispatchInput({ type: 'confirmed', sessionId, requestId })
      const records = frame.type === 'snapshot' ? (frame.records as { event: import('./conversation').WireEvent }[] || []).map(r => r.event) : frame.type === 'event' ? [frame.event as import('./conversation').WireEvent] : []
      if (records.some(e => ['user/message', 'turn/start', 'turn/end', 'assistant/message'].includes(e.type))) void tracking.persist(data => observeLedger(data, [{ sessionId, sceneId: data.missions.find(m => m.sessionId === sessionId)?.sceneId || data.sceneSessions?.find(b => b.sessionId === sessionId)?.sceneId || '', events: records, queue: null, partial: true }], new Date().toISOString())).catch(e => setStatus(`追踪记录保存失败：${String(e)}`))
      if (frame.type === 'snapshot') setStatus('已同步')
      if (frame.type === 'event') {
        const event = frame.event as { type: string; data?: { source?: { kind?: string; rpcId?: string } } }
        if (event.type === 'turn/end') { setStatus('本轮已结束'); void refresh().catch(() => undefined) }
      }
    }).then(fn => { if (cancelled) fn(); else dispose = fn }).catch(e => setStatus(String(e)))
    return () => { cancelled = true; dispose?.() }
  }, [sessionId, engine.status, refreshKey, selectedAgent?.parentSessionId, selectedAgent?.mode])
  useEffect(() => { tail.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [conversation.events.length, conversation.live.length, pending])

  const create = async () => {
    setSending(true)
    try {
      const result = await tracking.createSession(scene.id)
      if (currentScene.current === scene.id) {
        setSessionId(result.sessionId)
        onSessionChange?.(result.sessionId)
      }
      await refresh()
      setStatus('会话已创建')
    } catch (e) { report(String(e)) } finally { setSending(false) }
  }
  const send = async () => {
    if (!text.trim() || !sessionId || sending || readOnlyChild) return
    const outgoing = outgoingInput(sessionId, text.trim(), tracking.current()?.workLedger?.messages || [], pending, uid)
    setSending(true)
    dispatchInput({ type: 'submit', sessionId, pending: outgoing })
    try {
      const delivery=agentPrompt(selectedAgent||{sessionId,name:sessionId,role:'conversation',ordinal:0,status:'unknown'},outgoing.id,outgoing.text)
      await tracking.send({ id: messageKey(sessionId, outgoing.id), sessionId, requestId: outgoing.id, sceneId: scene.id, text: outgoing.text, source: 'workbench', phase: 'saved', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), delivery })
      dispatchInput({ type: 'accepted', sessionId, text: outgoing.text })
      setStatus('输入已受理，等待引擎运行')
    } catch (e) { setStatus(`发送结果待确认，可重试同一输入。${String(e)}`) } finally { setSending(false) }
  }
  const approve = async (approval: Approval, value: string) => {
    try {
      await rpc('$events/result', { clientId: clientId.current, eventId: approval.eventId, outcome: { kind: 'result', value } })
      setApprovals(list => list.filter(a => a.eventId !== approval.eventId))
    } catch (e) { report(String(e)) }
  }
  const messages = conversation.events.map(eventMessage).filter((m): m is NonNullable<typeof m> => Boolean(m && m.text))

  // 桌面端会自动拉起引擎；此处只在启动中/失败时给客户可读反馈，不再引导「先去设置启动」。
  if (engine.status !== 'running') {
    const starting = engine.status === 'starting'
    const failed = engine.status === 'error'
    return (
      <div className="page chat-offline">
        <Empty
          icon={<MessageSquare size={36} />}
          title={starting ? '正在连接官方引擎' : failed ? '引擎未能自动启动' : '正在准备对话环境'}
          text={
            starting
              ? '工作台已自动启动 DeepSeek Harness，连接完成后即可在当前场景对话与执行。'
              : failed
                ? `${engine.lastError || engine.message || '启动失败'}。可重试自动启动，或到设置查看运行时是否完整。`
                : '官方引擎会在打开工作台时自动连接。若长时间未就绪，可手动重试。'
          }
          action={
            <Button
              variant="primary"
              disabled={starting}
              onClick={() => {
                void call('engine_start')
                  .then(() => report('引擎已启动，正在连接'))
                  .catch((error) => report(String(error)))
              }}
            >
              <Sparkles size={16} />
              {starting ? '启动中…' : '重试启动引擎'}
            </Button>
          }
        />
      </div>
    )
  }
  return <div className={`chat-layout ${embedded ? 'embedded-chat' : ''}`} aria-label={status || '对话与执行'}><aside className="session-list"><Button variant="primary" disabled={sending} onClick={() => { void create() }}><Plus size={16} />新建对话</Button><div className="list-panel-title">最近会话<button className="icon-button" title="刷新会话" onClick={() => { void refresh().catch(e => report(String(e))) }}><RefreshCw size={13} /></button></div>{sessions.map(session => <button key={session.sessionId} className={`session-item ${sessionId === session.sessionId ? 'selected' : ''}`} onClick={() => { setSessionId(session.sessionId); onSessionChange?.(session.sessionId) }}><MessageSquare size={15} /><div><strong>{titleOf(session)}</strong><small>{session.running ? '运行中' : session.cwd?.split(/[\\/]/).pop() || '会话'}</small></div>{session.running && <i className="live-dot" />}</button>)}</aside><section className="conversation"><div className="messages">{!sessionId && <Empty icon={<Sparkles size={33} />} title="让想法进入行动" text="新建对话将绑定当前场景目录。模型、工具与运行状态由官方引擎提供。" action={<Button onClick={() => { void create() }} disabled={sending}><Plus size={15} />在此场景创建会话</Button>} />}{messages.map(message => <article className={`message ${message.role}`} key={message.id}><div className="message-avatar">{message.role === 'user' ? '我' : message.role === 'tool' ? '↗' : 'F'}</div><div><div className="message-name">{message.role === 'user' ? '你' : message.role === 'assistant' ? 'Forge' : message.role === 'tool' ? '工具结果' : '运行错误'}</div><div className="markdown-preview"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown></div></div></article>)}{pending && <article className="message pending"><div className="message-avatar">我</div><div><div className="message-name">你 · 等待确认</div><p>{pending.text}</p></div></article>}{conversation.live && <article className="message assistant"><div className="message-avatar">F</div><div><div className="message-name">Forge · 正在生成</div><div className="markdown-preview"><ReactMarkdown>{conversation.live}</ReactMarkdown></div></div></article>}{conversation.error && <div className="error-banner">{conversation.error}<Button onClick={() => setRefreshKey(k => k + 1)}>恢复连接</Button></div>}<div ref={tail} /></div><div className="approval-stack">{approvals.map(approval => <div className="approval" key={approval.eventId}><header><ShieldCheck size={18} /><strong>{approval.event === 'approval/request' ? '工具操作需要确认' : '引擎等待交互'}</strong></header><pre>{JSON.stringify(approval.request, null, 2)}</pre>{approval.event === 'approval/request' ? <div className="row"><Button onClick={() => { void approve(approval, 'rejected') }}><X size={14} />拒绝</Button><Button variant="primary" onClick={() => { void approve(approval, 'allowed-once') }}><Check size={14} />允许这一次</Button></div> : <Button onClick={() => { void call('engine_open_ui').catch(e => report(String(e))) }}>打开引擎处理</Button>}</div>)}</div><div className="chat-composer"><textarea aria-label="对话输入" disabled={!sessionId || readOnlyChild} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} placeholder={readOnlyChild ? '此节点暂不支持继续对话，请向主控提问' : sessionId ? '说说你想完成什么，Shift + Enter 换行…' : '先选择或创建一个会话…'} rows={3} /><footer><div className="model-picker"><ChevronDown size={13} /><select aria-label="选择模型" disabled={!sessionId || !catalog || Boolean(selectedAgent?.parentSessionId)} value={model} onChange={e => { const value = e.target.value; const [provider, selectedModel] = value.split('|||'); void rpc<{ selected: { provider: string; model: string } }>('session/selectModel', { request: { sessionId, provider, model: selectedModel } }).then(result => setModel(`${result.selected.provider}|||${result.selected.model}`)).catch(err => report(String(err))) }}>{catalog?.groups.flatMap(group => group.models.map(m => <option key={`${group.id}-${m.id}`} value={`${group.id}|||${m.id}`}>{group.name} / {m.name}</option>))}{(!model || !catalog?.groups.length) && <option value="">{catalog?.groups.length ? '正在读取会话模型' : '请先配置模型'}</option>}</select></div><div className="row"><button className="icon-button" title="停止当前轮" disabled={!sessionId || Boolean(selectedAgent?.parentSessionId)} onClick={() => { void rpc('session/cancel', { request: { sessionId } }).then(() => setStatus('停止已受理，队列仍保留')).catch(e => report(String(e))) }}><CircleStop size={19} /></button><button className="send-button" title="发送" disabled={!sessionId || !text.trim() || sending || readOnlyChild} onClick={() => { void send() }}>{sending ? <LoaderCircle size={17} className="spin" /> : <ArrowUp size={19} />}</button></div></footer></div></section></div>
}
