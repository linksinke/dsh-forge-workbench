import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown, ChevronUp, PanelRight } from 'lucide-react'
import type { AppData, EngineStatus, Page, Scene } from '@/model'
import type { SessionSnapshot } from '@/lib/statusbar-model'
import { ScopedQuickChat } from '@/features/chat/ScopedQuickChat'
import { ConversationExpandButton } from '@/components/ConversationExpandButton'
import { EngineUiBlockedContext } from '@/features/chat/EngineChat'
import type { EngineSession } from './orchestrator'
import { NeuralSpace } from './NeuralSpace'
import { sessionTitle } from './brain-monitor'
import { defaultBrainSession } from './brain-monitor'
import { native } from '@/lib/native'
import { useTracking } from './WorkTracking'
import { centerOf, namedSession } from './agent-center'
import type { ReceiptSpeechControl } from './useReceiptSpeech'
import { watchedWork } from './brain-monitor'
import { WorkConversation } from './WorkConversation'
import { PaneDivider } from './PaneDivider'
import { paneExtent } from './brain-layout'
import { useBrainLayout, usePaneSize } from './useBrainLayout'
import './brain-workbench.css'
import { programDirectory } from './program-workspace'

interface Props {
  receiptSpeech?: ReceiptSpeechControl
  data: AppData
  scene: Scene
  engine: EngineStatus
  sessions: EngineSession[]
  sessionSnapshot?: SessionSnapshot
  update: (change: (data: AppData) => AppData) => void
  report: (message: string) => void
  initialSelected?: string
  initialSessionId?: string
  onSessionChange?: (id: string) => void
  onOpen: (page: Page, id?: string) => void
}

export function BrainWorkbench({ data, scene, engine, sessions, sessionSnapshot, update, report, initialSelected, initialSessionId = '', onSessionChange, onOpen, receiptSpeech }: Props) {
  const tracking = useTracking()
  const [layout, setLayout] = useBrainLayout(data.portableRoot)
  const collapsed = layout.dockCollapsed
  const quickChatOpen = layout.quickChatOpen
  const setCollapsed = (value: boolean) => setLayout({ dockCollapsed: value })
  const [resizing, setResizing] = useState(false)
  const parentBlocked = useContext(EngineUiBlockedContext)
  const workspace = useRef<HTMLDivElement>(null)
  const graph = useRef<HTMLDivElement>(null)
  const creatingRoot=useRef(false)
  const createdRoot=useRef<{sceneId:string;directory:string;sessionId:string}|undefined>(undefined)
  const currentScene=useRef(scene.id);currentScene.current=scene.id
  const size = usePaneSize(workspace)
  const dockWidth = paneExtent(layout.dockWidth, size.width, 41, 360, 280, .52)
  const quickHeight = paneExtent(layout.quickChatHeight, size.height, 9, 180, 160, .46)
  const [selectedSession, setSelectedSession] = useState(initialSessionId)
  const [focusedNode, setFocusedNode] = useState(initialSessionId ? `session:${initialSessionId}` : '')
  const work = useMemo(() => watchedWork(data), [data])
  useEffect(() => { setSelectedSession(initialSessionId) }, [initialSessionId])
  const changeSession = (id: string) => { setSelectedSession(id); onSessionChange?.(id) }
  const selectSession = (id: string) => { changeSession(id); setFocusedNode(`session:${id}`); setCollapsed(false); if(centerOf(data).agents.find(a=>a.sessionId===id)?.role==='branch')setLayout({quickChatOpen:true}) }
  const selectNode = (kind: string, id: string) => {
    if (kind === 'workspace') {
      const main = data.missions.find(m=>m.status==='running'&&m.sceneId===scene.id) || data.missions.find(m=>m.sceneId===scene.id)
      const target = main?.sessionId || defaultBrainSession(sessions.filter(s=>!s.parentSessionId),programDirectory(data)) || (createdRoot.current?.sceneId===scene.id&&createdRoot.current.directory===programDirectory(data)?createdRoot.current.sessionId:'')
      if(target){selectSession(target);setLayout({quickChatOpen:true})}
      else if(native&&engine.status==='running') {
        if(creatingRoot.current)return
        creatingRoot.current=true
        void tracking.createSession(scene.id).then(result=>{createdRoot.current={sceneId:scene.id,directory:programDirectory(data),sessionId:result.sessionId};if(currentScene.current===scene.id){selectSession(result.sessionId);setLayout({quickChatOpen:true})}}).catch(value=>report(String(value))).finally(()=>{creatingRoot.current=false})
      }
      else report('连接桌面引擎后，可以从主节点创建当前场景对话')
    }
    if (kind === 'session') selectSession(id)
    if (kind === 'mission' || kind === 'task') {
      const item = work.find(item => item.kind === kind && item.id === id)
      if (item) {
        setFocusedNode(item.nodeId); setCollapsed(false)
        if (item.sessionId) changeSession(item.sessionId)
      }
    }
  }
  const openNode = (page: Page, id?: string) => {
    if (page === 'home' && id && work.some(item => item.kind === 'mission' && item.id === id)) { selectNode('mission', id); return }
    onOpen(page, id)
  }
  const currentSession = sessions.find(item => item.sessionId === selectedSession)
  const quickChatLabel = currentSession
    ? namedSession(data, currentSession.sessionId, sessionTitle(currentSession, currentSession.projections?.values || {}))
    : selectedSession ? namedSession(data,selectedSession) : '选择会话后开始'
  return <EngineUiBlockedContext.Provider value={parentBlocked || resizing}><div ref={workspace} className={`brain-workbench ${collapsed ? 'dock-collapsed' : ''} ${resizing ? 'pane-resizing' : ''}`} style={{ '--brain-dock-width': `${dockWidth.value}px`, '--brain-quick-height': `${quickHeight.value}px` } as CSSProperties}>
    <div ref={graph} className={`brain-graph ${quickChatOpen ? 'quick-chat-open' : ''}`}>
      <div className="brain-graph-canvas"><NeuralSpace data={data} sessions={sessions} engine={engine} sessionSnapshot={sessionSnapshot} update={update} report={report} initialSelected={initialSelected} focusedNode={focusedNode} onSelectNode={selectNode} onOpen={openNode} onSession={selectSession} /></div>
      {quickChatOpen && <PaneDivider label="调整中枢对话高度" orientation="horizontal" value={quickHeight.value} min={quickHeight.min} max={quickHeight.max} direction={-1} onChange={quickChatHeight => setLayout({ quickChatHeight })} onActiveChange={setResizing} />}
      <section className="brain-quick-chat" aria-label="中枢快速对话">
        <header className="brain-quick-chat-header">
        <div className="brain-quick-chat-title"><strong>AI对话</strong>{quickChatOpen && <ConversationExpandButton region={graph} />}</div>
        <button className="brain-quick-chat-toggle" aria-label={quickChatOpen ? '收起中枢对话' : '展开中枢对话'} aria-expanded={quickChatOpen} onClick={() => setLayout({ quickChatOpen: !quickChatOpen })}>
          <span><small>{quickChatLabel}</small></span>
          <i className={currentSession?.running ? 'running' : ''}>{engine.status !== 'running' ? '等待引擎' : currentSession?.running ? '运行中' : selectedSession ? '空闲' : '未选择'}</i>
          {quickChatOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>
        </header>
        {quickChatOpen && <div className="brain-quick-chat-body"><ScopedQuickChat agent={centerOf(data).agents.find(a=>a.sessionId===selectedSession)} scene={scene} engine={engine} report={report} initialSessionId={selectedSession} embedded onSessionChange={selectSession} /></div>}
      </section>
    </div>
    {!collapsed && <PaneDivider label="调整图谱与盯盘宽度" orientation="vertical" value={dockWidth.value} min={dockWidth.min} max={dockWidth.max} direction={-1} onChange={dockWidth => setLayout({ dockWidth })} onActiveChange={setResizing} />}
    <button className="brain-dock-toggle" aria-label={collapsed ? '展开' : '收起'} aria-expanded={!collapsed} title={collapsed ? '展开' : '收起'} onClick={event => { if (!collapsed) event.currentTarget.blur(); setCollapsed(!collapsed) }}><PanelRight size={18} /></button>
    <WorkConversation data={data} update={update} receiptSpeech={receiptSpeech} scene={scene} engine={engine} sessions={sessions} sessionSnapshot={sessionSnapshot} sessionId={selectedSession} onSessionChange={changeSession} report={report} onOpen={onOpen} collapsed={collapsed} focusedNode={focusedNode} onFocusNode={setFocusedNode} onReveal={() => setCollapsed(false)} monitorHeight={layout.monitorHeight} onMonitorHeightChange={monitorHeight => setLayout({ monitorHeight })} onResizeActiveChange={setResizing} />
  </div></EngineUiBlockedContext.Provider>
}
