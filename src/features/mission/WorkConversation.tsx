import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { CheckCheck, ChevronRight, ListTodo, MessageSquare, RefreshCw } from 'lucide-react'
import { EngineChat } from '@/features/chat/EngineChat'
import { ConversationExpandButton } from '@/components/ConversationExpandButton'
import { native } from '@/lib/native'
import { useTracking } from './WorkTracking'
import { bindingLabel } from './scene-sessions'
import { WorkLedgerPanel } from './WorkLedgerPanel'
import { sessionSummary, type SessionSnapshot } from '@/lib/statusbar-model'
import type { AppData, EngineStatus, Page, Scene } from '@/model'
import type { EngineSession } from './orchestrator'
import { defaultBrainSession, formatUsage, recentSessions, sessionTitle, sessionUsage, workSummary, type WatchedWork } from './brain-monitor'
import { useBrainUsage } from './useBrainUsage'
import { PaneDivider } from './PaneDivider'
import { ReceiptCenter } from './ReceiptCenter'
import { namedSession } from './agent-center'
import type { ReceiptSpeechControl } from './useReceiptSpeech'
import { paneExtent } from './brain-layout'
import { usePaneSize } from './useBrainLayout'
import './brain-workbench.css'
import { programDirectory } from './program-workspace'
import { ConversationReporting } from './ConversationReporting'
import { roundChain } from './session-rounds'

export interface WorkConversationProps {
  update?: (change:(s:AppData)=>AppData)=>void
  receiptSpeech?: ReceiptSpeechControl
  data: AppData
  scene: Scene
  engine: EngineStatus
  sessions: EngineSession[]
  sessionSnapshot?: SessionSnapshot
  sessionId: string
  onSessionChange: (id: string) => void
  report: (message: string) => void
  onOpen: (page: Page, id?: string) => void
  collapsed?: boolean
  fullPage?: boolean
  monitorHeight?: number | null
  onMonitorHeightChange?: (height: number) => void
  onResizeActiveChange?: (active: boolean) => void
  focusedNode?: string
  onFocusNode?: (id: string) => void
  onReveal?: () => void
}

/** 中枢保留上下工作区；完整对话页只展示DSH会话，复用会话选择与状态。 */
export function WorkConversation({ data, scene, engine, sessions, sessionSnapshot, sessionId, onSessionChange, report, onOpen, collapsed = false, fullPage = false, monitorHeight, onMonitorHeightChange, onResizeActiveChange, focusedNode: externalFocus, onFocusNode, onReveal, update, receiptSpeech }: WorkConversationProps) {
  const tracking = useTracking()
  const currentScene = useRef(scene.id); currentScene.current = scene.id
  const selectedSession = useRef(sessionId); selectedSession.current = sessionId
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const dockId = useId()
  const [localFocus, setLocalFocus] = useState('')
  const focusedNode = externalFocus ?? localFocus
  const focus = (id: string) => { setLocalFocus(id); onFocusNode?.(id) }
  const [tab, setTab] = useState<'work' | 'usage' | 'receipts' | 'ledger'>('work')
  const [allWork, setAllWork] = useState(false)
  const [creating, setCreating] = useState(false)
  const [localMonitorHeight, setLocalMonitorHeight] = useState<number | null>(null)
  const dock = useRef<HTMLElement>(null)
  const size = usePaneSize(dock)
  const split = paneExtent(monitorHeight ?? localMonitorHeight, size.height, 9, 130, 180, .36)
  const setMonitorHeight = onMonitorHeightChange || setLocalMonitorHeight
  const sorted = useMemo(() => recentSessions(sessions, sessions.length), [sessions])
  const recent = sorted.slice(0, 30)
  const ids = fullPage ? [] : recent.map(item => item.sessionId)
  if (sessionId && !ids.includes(sessionId)) ids.push(sessionId)
  const synchronized = engine.status === 'running' && engine.connected !== false && (!sessionSnapshot || !sessionSummary(sessions, sessionSnapshot, engine, Date.now()).stale)
  const usage = useBrainUsage(ids, !collapsed && synchronized && native)
  const summary = useMemo(() => workSummary(data), [data])
  const { work, unfinished } = summary
  const displayedWork = allWork ? work : unfinished
  const current = sessions.find(item => item.sessionId === sessionId)
  const rounds = useMemo(() => sessionId ? roundChain(data, sessionId) : [], [data.sessionRounds, data.portableRoot, sessionId])
  const roundIndex = rounds.indexOf(sessionId)
  const previousRound = roundIndex > 0 ? rounds[roundIndex - 1] : undefined
  const currentMission = data.missions.find(item => item.sessionId === sessionId)
  const currentReading = usage.readings[sessionId]
  const valuesOf = (session: EngineSession) => usage.readings[session.sessionId]?.projection?.values || session.projections?.values || {}
  const currentValues = currentReading?.projection?.values || current?.projections?.values || {}
  const meter = sessionUsage(currentValues)
  const currentDirectory = current?.cwd || currentMission?.directory
  const autoCreate = useRef('')
  useEffect(() => {
    const directory=programDirectory(data)
    if (!native || engine.status !== 'running' || sessionSnapshot && !sessionSnapshot.loaded || !data.programWorkspace?.workspaceId || sessionId || autoCreate.current === directory || !fullPage && defaultBrainSession(sessions,directory)) return
    autoCreate.current=directory
    void tracking.createSession(scene.id, undefined, fullPage ? 'workbench-chat' : undefined).then(result=>{if(currentScene.current===scene.id)onSessionChange(result.sessionId)}).catch(reason=>report(String(reason)))
  }, [sessionId, engine.status, sessionSnapshot?.loaded, data.programWorkspace?.workspaceId, data.programWorkspace?.directory, sessions])

  useEffect(() => {
    if (!sessionId) {
      const id = fullPage ? data.workbenchChats?.selections?.chat : defaultBrainSession(sessions, programDirectory(data))
      if (id) onSessionChange(id)
    }
  }, [sessions, data.programWorkspace?.directory, data.portableRoot, sessionId, onSessionChange])
  useEffect(() => {
    const selected = work.find(item => item.nodeId === externalFocus)
    if (selected) {
      setTab('work')
      if (selected.state === 'done' || selected.state === 'stopped') setAllWork(true)
    }
  }, [externalFocus, work])

  const selectSession = (id: string, nodeId = `session:${id}`) => {
    onSessionChange(id); focus(nodeId); onReveal?.()
  }
  const acceptOfficialSession = (id: string) => {
    onSessionChange(id)
    if (id !== sessionId) focus(`session:${id}`)
  }
  const selectWork = (item: WatchedWork) => {
    focus(item.nodeId); onReveal?.()
    if (item.sessionId) onSessionChange(item.sessionId)
  }
  const createSession = async () => {
    if (creating) return
    const source = sessionId
    setCreating(true)
    try {
      const result = source ? await tracking.nextRound(scene.id, source) : await tracking.createSession(scene.id)
      if (currentScene.current === scene.id && selectedSession.current === source) selectSession(result.sessionId)
    } catch (error) { report(String(error)) }
    finally { setCreating(false) }
  }

  return (
<aside id={dockId} className={`brain-dock ${fullPage ? 'conversation-workspace' : ''}`} style={{ '--brain-monitor-height': `${split.value}px` } as CSSProperties} ref={dock} hidden={collapsed} aria-label={fullPage ? 'DSH 对话' : '工作盯盘与 DSH 对话'}>
        {!fullPage && <>
        <section className="brain-monitor" aria-label="工作盯盘">
          <header className="brain-panel-header">
            <div className="brain-tabs" role="tablist" aria-label="盯盘内容">
              <button id={`${dockId}-work-tab`} role="tab" aria-controls={`${dockId}-work-panel`} aria-selected={tab === 'work'} onClick={() => setTab('work')}>工作盯盘 <b>{unfinished.length}</b></button>
              <button id={`${dockId}-usage-tab`} role="tab" aria-controls={`${dockId}-usage-panel`} aria-selected={tab === 'usage'} onClick={() => setTab('usage')}>用量追踪</button>
              <button data-receipt-tab role="tab" aria-selected={tab==='receipts'} onClick={()=>setTab('receipts')}>回执中心</button>
              <button role="tab" aria-selected={tab==='ledger'} onClick={()=>setTab('ledger')}>消息与问题</button>
            </div>
            <span className={`brain-sync ${usage.error ? 'warning' : engine.status === 'running' ? 'online' : ''}`} title={usage.error || (usage.lastSync ? `上次用量同步 ${new Date(usage.lastSync).toLocaleTimeString()}` : '等待用量同步')}>
              <i />{engine.status !== 'running' ? '等待引擎' : !synchronized ? '等待同步' : usage.syncing ? '同步中' : usage.error ? '同步异常' : '自动同步'}
            </span>
          </header>
          {tab === 'ledger' ? <WorkLedgerPanel data={data} sessionId={sessionId} engine={engine} report={report} /> : tab === 'receipts' ? <ReceiptCenter data={data} engine={engine} live={synchronized} update={update} speech={receiptSpeech} onSession={id=>selectSession(id)} /> : tab === 'work' ? <div id={`${dockId}-work-panel`} role="tabpanel" aria-labelledby={`${dockId}-work-tab`} className="brain-work-panel">
            <div className="brain-work-summary"><span><i className="active" />{summary.active.length} 进行中</span><span><i className="attention" />{summary.attention.length} 待处理</span><span><i className="todo" />{summary.todo.length} 待开始</span><button aria-pressed={allWork} onClick={() => setAllWork(value => !value)}><CheckCheck size={12} />{allWork ? '收起已结束' : '含已结束'}</button></div>
            <div className="brain-work-list">
              {displayedWork.map(item => <div key={item.nodeId} className={`brain-work-item ${item.state} ${focusedNode === item.nodeId ? 'selected' : ''}`}>
                <button className="brain-work-select" onClick={() => selectWork(item)} title={item.detail}>
                  <i /><div><strong>{item.title}</strong><small>{data.scenes.find(scene => scene.id === item.sceneId)?.title || '未绑定场景'} · {item.kind === 'mission' ? '目标' : '任务'}</small></div><span>{item.label}</span>
                </button>
                {focusedNode === item.nodeId && <div className="brain-work-detail"><p>{item.detail || '尚无补充说明'}</p><button onClick={() => onOpen(item.kind === 'mission' ? 'home' : 'tasks', item.id)}>查看{item.kind === 'mission' ? '目标' : '任务'}详情<ChevronRight size={12} /></button></div>}
              </div>)}
              {!displayedWork.length && <div className="brain-empty"><ListTodo size={23} /><strong>当前没有待推进的工作</strong><span>目标和任务建立后会在这里跟踪进展。</span></div>}
            </div>
          </div> : <div id={`${dockId}-usage-panel`} role="tabpanel" aria-labelledby={`${dockId}-usage-tab`} className="brain-usage-panel">
            <div className="brain-usage-caption"><span>{synchronized ? `最近 ${recent.length} / ${sessions.length} · ${sessions.filter(item => item.running).length} 运行中` : '官方会话待同步 · 运行数 —'}</span><button className="icon-button" aria-label="刷新会话用量" title="刷新会话用量" disabled={usage.syncing || !synchronized} onClick={usage.refresh}><RefreshCw size={12} /></button></div>
            {usage.error && <p className="brain-usage-error" role="status">{usage.error}</p>}
            <div className="brain-usage-scroll"><table className="brain-usage-table"><thead><tr>{['会话', '状态', '模型（下一请求）', '轮次', '步数', '输入', '输出', '缓存读', '缓存写', '解码', '合计', '费用'].map(title => <th key={title}>{title}</th>)}</tr></thead><tbody>
              {recent.map(session => {
                const values = valuesOf(session)
                const stat = sessionUsage(values)
                const reading = usage.readings[session.sessionId]
                return <tr key={session.sessionId} className={sessionId === session.sessionId ? 'selected' : ''}>
                  <td><button onClick={() => selectSession(session.sessionId)} title={`${sessionTitle(session, values)}\n${session.cwd || '目录未返回'}`}>{namedSession(data,session.sessionId,sessionTitle(session, values))}</button></td><td><span className={session.running && synchronized ? 'running' : ''}>● {!synchronized ? '待同步' : session.running ? '运行中' : '空闲'}</span></td><td title={stat.model}>{stat.model}</td>
                  {[stat.turns, stat.steps, stat.input, stat.output, stat.cacheRead, stat.cacheWrite, stat.decode, stat.total].map((value, index) => <td key={index} title={`${value === undefined ? '引擎未返回' : value}${reading?.error ? ' · 同步失败，可能为旧值' : ''}`}>{formatUsage(value)}</td>)}
                  <td title="当前官方投影未提供费用，未估算价格">—</td>
                </tr>
              })}
            </tbody></table>{!recent.length && <div className="brain-empty">{engine.status === 'running' ? '暂无官方会话' : '引擎连接后显示会话用量'}</div>}</div>
          </div>}
        </section>
        <PaneDivider className="brain-splitter" label="调整盯盘与对话高度" orientation="horizontal" value={split.value} min={split.min} max={split.max} onChange={setMonitorHeight} onActiveChange={onResizeActiveChange} />
        </>}
        <section className="brain-conversation" aria-label="DeepSeek Harness 对话">
          <header className="brain-panel-header brain-chat-heading"><div className="brain-chat-title"><strong>{fullPage ? 'DSH 对话' : 'AI对话'}</strong>{!fullPage && <ConversationExpandButton region={dock} />}</div><div className="brain-chat-actions"><button className="brain-next-round" title={sessionId ? '继承当前会话历史，开始新一轮；已有下一轮时直接返回' : '准备第一轮对话'} aria-label="新一轮" disabled={creating || engine.status !== 'running' || engine.connected === false || !native} onClick={() => { void createSession() }}><RefreshCw size={13} className={creating ? 'spin' : ''} />{creating ? '接管中…' : '新一轮'}</button></div></header>
          {rounds.length > 1 && <nav className="brain-round-navigation" aria-label="对话轮次"><button disabled={!previousRound || creating} onClick={() => previousRound && selectSession(previousRound)}>上一轮</button><label>轮次<select aria-label="选择对话轮次" value={sessionId} disabled={creating} onChange={event => selectSession(event.target.value)}>{rounds.map((id, index) => <option key={id} value={id}>第 {index + 1} 轮{index === rounds.length - 1 ? ' · 最新' : ''}</option>)}</select></label><span title="本轮继承接管时的历史；之后在旧轮追加的消息不会自动同步">历史已关联</span></nav>}
          <ConversationReporting data={data} sessionId={sessionId} update={update} />
          <div className="brain-session-context" title={currentDirectory || (sessionId ? '正在读取原会话目录' : programDirectory(data))}>{sessionId ? `${bindingLabel(data, scene.id, sessionId, currentDirectory)} · ${currentDirectory || '正在读取'}` : `新会话目录 · ${programDirectory(data)}`}</div>
          {fullPage && <div className="ledger-toggle-row"><button aria-expanded={ledgerOpen} onClick={() => setLedgerOpen(v => !v)}>消息与问题{ledgerOpen ? ' · 收起' : ' · 展开'}</button></div>}
          {fullPage && ledgerOpen && <div className="conversation-ledger"><WorkLedgerPanel data={data} sessionId={sessionId} engine={engine} report={report} /></div>}
          <div className="brain-chat-body">{native && !sessionId && engine.status === 'running' ? <div className="brain-empty" role="status"><MessageSquare size={23}/><strong>正在准备程序工作区对话</strong><span>先核对工作区与已有会话；创建失败可点击“新一轮”重试。</span></div> : sessionId && !current && engine.status === 'running' ? <div className="brain-empty" role="status"><MessageSquare size={23} /><strong>正在读取所选官方会话</strong><span>{fullPage ? '会话确认后在此显示；也可打开其他已有对话。' : '会话确认后在此显示，可从用量追踪选择其他会话。'}</span></div> : <EngineChat scope={fullPage ? 'chat' : 'brain'} engine={engine} sessionId={sessionId} onSessionChange={acceptOfficialSession} visible={!collapsed} compact={!fullPage} hideHeader={!fullPage} />}</div>
          {sessionId && <footer className="brain-session-meter" title={currentReading?.error || '官方持久日志累计用量；解码速度由 decodeTokens / decodeMs 计算'}><span>{formatUsage(meter.turns)} 轮 · {formatUsage(meter.steps)} 步</span><span>{formatUsage(meter.total)} tok</span><span>{meter.speed === undefined ? '— tok/s' : `${meter.speed.toFixed(1)} tok/s`}</span>{currentReading?.error && <span className="stale">旧值</span>}</footer>}
        </section>
      </aside>
  )
}
