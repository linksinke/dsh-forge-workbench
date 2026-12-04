/**
 * 底部状态栏，承载引擎运行状态与工作台资源占用。
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Activity, Check, CircleDollarSign, Clock3, Cpu, FolderOpen, HardDrive, Info, LoaderCircle, MessageSquare, MoreHorizontal, PanelRightClose, PanelRightOpen, TriangleAlert, Volume2, VolumeX, X } from 'lucide-react'
import type { AppData, EngineStatus, WorkNotification } from '@/model'
import type { EngineSession } from '@/features/mission/orchestrator'
import { sessionTitle } from '@/features/mission/brain-monitor'
import { completionUpdates, formatBytes, formatPercent, formatUptime, memoryPercent, sessionSummary, type SavePhase, type SessionSnapshot, type StatusPanel } from '@/lib/statusbar-model'
import { useRuntimeMetrics } from '@/hooks/useRuntimeMetrics'
import { balanceIsLow, balanceSummaryLabel, mergedBalanceWallets, type BalanceApi } from '@/lib/account-balance-model'
import { AccountUsage } from './AccountUsage'
import { useAccountBalance } from '@/hooks/useAccountBalance'
import { nativeOverlayLayoutEvent } from '@/features/chat/engine-ui-layout'
import { centerOf } from '@/features/mission/agent-center'
import type { ReceiptSpeechControl } from '@/features/mission/useReceiptSpeech'
import { statusPopoverPosition } from './status-popover'
import './statusbar.css'

export interface StatusBarProps {
  balanceApi?: BalanceApi
  data: AppData
  saveStatus: string
  savePhase: SavePhase
  saveError: string
  lastSavedAt?: number
  engine: EngineStatus
  sessions: EngineSession[]
  sessionSnapshot: SessionSnapshot
  runtime: ReturnType<typeof useRuntimeMetrics>
  paths: { root: string; dataDir: string }
  panel: StatusPanel | null
  onPanelChange: (panel: StatusPanel | null) => void
  showInspectorToggle: boolean
  inspectorOpen: boolean
  inspectorLabel?: string
  onToggleInspector: () => void
  notificationsOpen: boolean
  onNotifications: () => void
  onOpenSession: (id: string) => void
  onShowBrain: () => void
  onShowSettings: () => void
  onShowVoiceSettings: () => void
  speech: ReceiptSpeechControl
  onOpenNotification: (item: WorkNotification) => void
  onRetrySave: () => void
  onExportRecovery: () => void
  onOpenDataDirectory: () => void
  onRefresh: () => void
}

/** 资源适配器仅驱动底栏，避免每秒时钟让整棵工作页面重渲染。 */
export function WorkspaceStatusBar(props: Omit<StatusBarProps, 'runtime'>) {
  const runtime = useRuntimeMetrics()
  return <StatusBar {...props} runtime={runtime} />
}

const titles: Record<StatusPanel, string> = { sessions: '官方会话', running: '运行中的会话', storage: '保存与本地数据', engine: 'DSH 连接', resources: '工作台运行资源', more: '更多运行信息' }
const timeLabel = (time?: number) => time ? new Date(time).toLocaleTimeString('zh-CN', { hour12: false }) : '尚无有效记录'
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div className="footer-detail-row"><dt>{label}</dt><dd>{children}</dd></div>
}

/** 引擎状态面板。 */
function ResourceSamplingTip() {
  const tipId = useId()
  return <div className="footer-metric-note">
    <span>资源数据为进程树采样值</span>
    <button type="button" className="footer-info-tip" aria-label="查看资源采样口径" aria-describedby={tipId}><Info size={12} /></button>
    <span className="footer-info-tooltip" id={tipId} role="tooltip">CPU 取采样间隔内的进程时间增量，首次采样需等待基线。内存为进程工作集汇总，共享页可能重复，不代表整机总体占用。</span>
  </div>
}

/** 固定壳层底栏；只消费真实数据与回调，不创建会话或读取账户凭据。 */
export function StatusBar(props: StatusBarProps) {
  const { data, saveStatus, savePhase, saveError, lastSavedAt, engine, sessions, sessionSnapshot, runtime, panel, onPanelChange } = props
  const container = useRef<HTMLElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const latestClose = useRef(onPanelChange)
  latestClose.current = onPanelChange
  const panelId = useId()
  const [position, setPosition] = useState<ReturnType<typeof statusPopoverPosition> | null>(null)
  const seen = useRef<Set<string> | undefined>(undefined)
  const [completion, setCompletion] = useState<{ item: WorkNotification; extra: number }>()
  const [clock, setClock] = useState(Date.now)
  const balance = useAccountBalance(true, props.balanceApi)
  const balanceValue = balance.result?.status === 'ready' ? balance.result : balance.lastGood
  const balanceWallets = balanceValue ? mergedBalanceWallets(balanceValue) : []
  const balanceLabel = balance.loading && !balanceValue ? '查询中' : balance.result?.status === 'not-configured' ? '未配置' : balanceSummaryLabel(balanceWallets)
  const balanceWarning = Boolean(balanceValue && (!balanceValue.available || balanceWallets.some(balanceIsLow)))
  const unread = data.notifications.filter(item => !item.read).length
  const voiceEnabled = centerOf(data).voice.enabled
  const voiceLabel = !voiceEnabled ? '播报关闭' : !props.speech.available ? '语音不可用' : props.speech.speaking ? '正在播报' : props.speech.armed ? '播报就绪' : '播报暂停'
  const summary = sessionSummary(sessions, sessionSnapshot, engine, Math.max(clock, Date.now()))
  const connected = engine.status === 'running' && engine.connected !== false
  const engineLabel = runtime.preview ? '浏览器预览' : connected ? 'DSH 已连接' : engine.status === 'starting' ? 'DSH 启动中' : engine.status === 'error' ? 'DSH 连接异常' : engine.status === 'running' ? 'DSH 待确认' : 'DSH 未启动'
  const engineTone = runtime.preview ? 'muted' : connected ? 'good' : engine.status === 'error' ? 'error' : 'warning'
  const cpu = runtime.stale ? '—' : formatPercent(runtime.snapshot?.cpuPercent)
  const memory = runtime.stale ? '—' : formatPercent(memoryPercent(runtime.snapshot))
  const showCompletion = Boolean(completion && savePhase === 'saved')
  const centerLabel = showCompletion ? `${completion!.item.title}${completion!.extra ? ` · 另 ${completion!.extra} 条` : ''}` : savePhase === 'error' ? '保存失败' : savePhase === 'pending' ? '待保存' : savePhase === 'saving' ? '正在保存' : saveStatus
  const list = (panel === 'running' ? sessions.filter(item => item.running) : sessions).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))

  // 状态栏始终32px。弹窗重叠时临时隐藏原生网页，不裁切或挤压其布局。
  useLayoutEffect(() => {
    if (!panel || !dialog.current) { setPosition(null); return }
    const place = () => {
      if (!dialog.current) return
      const anchor = trigger.current?.isConnected ? trigger.current : container.current?.querySelector<HTMLButtonElement>('.footer-more')
      if (!anchor) return
      const bounds = dialog.current.getBoundingClientRect()
      const next = statusPopoverPosition(anchor.getBoundingClientRect(), bounds, { width: window.innerWidth, height: window.innerHeight })
      setPosition(current => current?.left === next.left && current?.top === next.top && current?.maxHeight === next.maxHeight ? current : next)
      window.dispatchEvent(new Event(nativeOverlayLayoutEvent))
    }
    const observer = new ResizeObserver(place)
    observer.observe(dialog.current)
    if (container.current) observer.observe(container.current)
    window.addEventListener('resize', place)
    place()
    return () => { observer.disconnect(); window.removeEventListener('resize', place); requestAnimationFrame(() => window.dispatchEvent(new Event(nativeOverlayLayoutEvent))) }
  }, [panel])

  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    const next = completionUpdates(seen.current, data.notifications)
    seen.current = next.known
    if (next.additions.length) setCompletion(current => ({ item: next.additions[0], extra: next.additions.length - 1 + (current ? current.extra + 1 : 0) }))
  }, [data.notifications])
  useEffect(() => {
    if (!completion) return
    const timer = setTimeout(() => setCompletion(undefined), 6000)
    return () => clearTimeout(timer)
  }, [completion])
  const close = (restore = false) => {
    onPanelChange(null)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!panel) return
    const focusFrame = requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true }))
    const outside = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) latestClose.current(null) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { latestClose.current(null); trigger.current?.focus({ preventScroll: true }) } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { cancelAnimationFrame(focusFrame); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [panel])
  const toggle = (next: StatusPanel, event: MouseEvent<HTMLButtonElement>) => {
    trigger.current = event.currentTarget
    onPanelChange(panel === next ? null : next)
  }
  const disclosure = (next: StatusPanel) => ({ 'aria-haspopup': 'dialog' as const, 'aria-expanded': panel === next, 'aria-controls': panel === next ? panelId : undefined })

  return <footer className="statusbar global-statusbar" ref={container} aria-label="全局工作状态栏">
    <div className="footer-work">
      <button className="footer-sessions" title={`官方会话${summary.stale ? ' · 待同步' : ''} · 上次同步 ${timeLabel(sessionSnapshot.lastSync)}`} onClick={event => toggle('sessions', event)} {...disclosure('sessions')}><MessageSquare size={13} /><span>会话</span><strong>{summary.total ?? '—'}</strong>{summary.stale && <span className="footer-stale-dot" aria-label="待同步" />}</button>
      <button className="footer-running" title="查看官方会话中的实际运行状态" onClick={event => toggle('running', event)} {...disclosure('running')}><Activity size={13} /><span>运行</span><strong>{summary.running ?? '—'}</strong></button>
      <button className={`footer-voice ${voiceEnabled&&props.speech.armed?'active':''} ${props.speech.speaking?'speaking':''}`} title={!voiceEnabled||!props.speech.available?`${voiceLabel} · 点击打开语音设置`:`${voiceLabel} · 点击${props.speech.armed?'暂停':'恢复'}`} aria-label={voiceLabel} onClick={()=>{if(!voiceEnabled||!props.speech.available)props.onShowVoiceSettings();else if(props.speech.armed)props.speech.stop();else props.speech.arm()}}>{voiceEnabled&&props.speech.armed?<Volume2 size={13}/>:<VolumeX size={13}/>}<span>{voiceLabel}</span></button>
    </div>
    <button className={`footer-save ${savePhase}`} title={showCompletion ? `${completion!.item.detail} · 点击查看；展示不会标记已读` : saveError || `${saveStatus} · 最近保存 ${timeLabel(lastSavedAt)}`} onClick={event => {
      if (showCompletion) { close(); props.onOpenNotification(completion!.item) }
      else toggle('storage', event)
    }} aria-live="polite" {...(showCompletion ? {} : disclosure('storage'))}>
      {savePhase === 'error' ? <TriangleAlert size={13} /> : ['saving', 'pending', 'loading'].includes(savePhase) ? <LoaderCircle size={13} className="spin" /> : showCompletion && completion?.item.event === 'ended' ? <Activity size={13} /> : <Check size={13} />}
      <span className="footer-save-label">{centerLabel}</span>
    </button>
    <div className="footer-runtime">
      {props.showInspectorToggle && <button className="scene-panel-toggle" onClick={props.onToggleInspector} title={(props.inspectorOpen ? '收起' : '展开') + (props.inspectorLabel || '场景信息')} aria-label={(props.inspectorOpen ? '收起' : '展开') + (props.inspectorLabel || '场景信息')} aria-expanded={props.inspectorOpen} aria-controls={props.inspectorOpen ? 'scene-inspector' : undefined}>{props.inspectorOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}</button>}
      <button className={`footer-connection ${engineTone}`} title={engine.lastError || engine.message || engineLabel} onClick={event => toggle('engine', event)} {...disclosure('engine')}><span className="footer-connection-dot" /><span>{engineLabel}</span></button>
      <span className="footer-divider" />
      <button className="footer-cpu" title="工作台可访问进程树 CPU，占可用逻辑核总容量" onClick={event => toggle('resources', event)} {...disclosure('resources')}><Cpu size={13} /><span>CPU</span><strong>{cpu}</strong></button>
      <button className="footer-memory" title="工作台进程树工作集汇总与整机物理内存之比，共享页可能重复" onClick={event => toggle('resources', event)} {...disclosure('resources')}><HardDrive size={13} /><span>MEM</span><strong>{memory}</strong></button>
      <time className="footer-clock footer-current-time" dateTime={new Date(clock).toISOString()} title={new Date(clock).toLocaleString('zh-CN', { hour12: false })}><Clock3 size={13} /><span>{new Date(clock).toLocaleTimeString('zh-CN', { hour12: false })}</span></time>
      <button className={`footer-balance ${balanceWarning ? 'warning' : balanceValue ? 'good' : ''}`} title={balance.result?.status === 'error' || balance.result?.status === 'not-configured' ? balance.result.message : '模型账户金额余量；同一账户按模型去重，不同币种分别汇总'} aria-label={`模型金额余量 ${balanceLabel}`} onClick={event => toggle('more', event)} {...disclosure('more')}><CircleDollarSign size={13} /><span>余量</span><strong>{balanceLabel}</strong></button>
      <button className="footer-more" title="更多运行信息" aria-label="更多运行信息" onClick={event => toggle('more', event)} {...disclosure('more')}><MoreHorizontal size={16} /></button>
    </div>

    {panel && <section ref={dialog} data-native-overlay className="footer-popover" style={position ? { ...position, visibility: 'visible' } : { visibility: 'hidden' }} role="dialog" aria-label={titles[panel]} id={panelId}>
      <header><h2>{titles[panel]}</h2><button aria-label="关闭底栏详情" title="关闭" onClick={() => close(true)}><X size={16} /></button></header>
      <div className="footer-popover-body">
        {panel === 'more' && <AccountUsage balance={balance} onShowUsage={() => { close(); props.onShowBrain() }} onSettings={() => { close(); props.onShowSettings() }} />}
        {(panel === 'sessions' || panel === 'running') && <>
          <p className={summary.stale ? 'footer-warning' : ''}>{summary.stale ? sessionSnapshot.error || (runtime.preview ? '浏览器预览未连接官方会话，数量未知。' : '会话数据待同步，以下如有内容为上次有效快照。') : `会话 ${sessions.length} · 运行 ${sessions.filter(item => item.running).length}`}<br />上次同步：{timeLabel(sessionSnapshot.lastSync)}{sessionSnapshot.syncing && ' · 正在同步'}</p>
          <div className="footer-session-list">{list.slice(0, 50).map(item => <button key={item.sessionId} title={item.cwd || item.sessionId} onClick={() => { close(); props.onOpenSession(item.sessionId) }}><MessageSquare size={14} /><span><strong>{sessionTitle(item)}</strong><small>{item.cwd || item.sessionId}</small></span><em>{summary.stale ? '待同步' : item.running ? '运行中' : '已保存'}</em></button>)}</div>
          {!list.length && <p>{sessionSnapshot.loaded && !summary.stale ? panel === 'running' ? '当前没有运行中的官方会话。' : '当前没有官方会话。' : '取得有效会话快照后在此显示。'}</p>}
          {list.length > 50 && <p>显示最近 50 条，共 {list.length} 条；完整会话可在 DSH 页面查看。</p>}
          <div className="footer-panel-actions"><button onClick={props.onRefresh}>重新读取</button><button onClick={() => { close(); props.onShowBrain() }}>进入大脑盯盘</button></div>
        </>}
        {panel === 'storage' && <>
          <dl><Detail label="保存状态">{saveStatus}</Detail><Detail label="最近写入">{timeLabel(lastSavedAt)}</Detail><Detail label="程序位置">{props.paths.root}</Detail><Detail label="数据位置">{props.paths.dataDir}</Detail></dl>
          {saveError && <p className="footer-error" role="alert">{saveError}</p>}
          <p>{runtime.preview ? '浏览器预览使用本地存储，不代表桌面数据库已写入。' : '工作台数据保存在本机；保存失败时当前编辑继续保留在窗口中。'}</p>
          <div className="footer-panel-actions">{savePhase === 'error' && <button onClick={props.onRetrySave}>重试保存</button>}<button onClick={props.onExportRecovery}>导出恢复副本</button><button disabled={runtime.preview} onClick={props.onOpenDataDirectory}><FolderOpen size={13} />打开数据目录</button></div>
        </>}
        {panel === 'engine' && <>
          <dl><Detail label="连接状态">{engineLabel}</Detail><Detail label="引擎版本">{engine.version || '—'}</Detail><Detail label="进程 PID">{engine.pid ?? '—'}</Detail><Detail label="连接代次">{engine.generation ?? '—'}</Detail><Detail label="会话同步">{timeLabel(sessionSnapshot.lastSync)}</Detail></dl>
          {(engine.lastError || engine.message) && <p className={engine.lastError ? 'footer-error' : ''}>{engine.lastError || engine.message}</p>}
          <div className="footer-panel-actions"><button onClick={props.onRefresh}>刷新连接状态</button><button onClick={() => { close(); props.onShowSettings() }}>查看引擎设置</button></div>
        </>}
        {(panel === 'resources' || panel === 'more') && <>
          <dl><Detail label="统计范围">{runtime.snapshot?.scope || (runtime.preview ? '浏览器预览未读取原生资源' : '等待主程序资源采样')}</Detail><Detail label="CPU">{cpu}{runtime.snapshot?.logicalCpuCount ? ` · 归一化到 ${runtime.snapshot.logicalCpuCount} 个逻辑核` : ''}</Detail><Detail label="MEM">{memory} · {formatBytes(runtime.snapshot?.memoryBytes)}</Detail><Detail label="整机物理内存">{formatBytes(runtime.snapshot?.totalMemoryBytes)}</Detail><Detail label="已采样进程">{runtime.snapshot ? `${runtime.snapshot.sampledProcessCount} / ${runtime.snapshot.processCount ?? '—'}` : '—'}</Detail><Detail label="采样时间">{timeLabel(runtime.snapshot?.sampledAt)}{runtime.stale ? ' · 已过期' : ''}</Detail><Detail label="本次运行时长">{formatUptime(runtime.uptimeSeconds)}</Detail></dl>
          <ResourceSamplingTip />
          {(runtime.error || runtime.snapshot?.warning) && <p className="footer-warning">{runtime.error || runtime.snapshot?.warning}</p>}
          {panel === 'more' && <dl><Detail label="会话／运行">{summary.total ?? '—'} / {summary.running ?? '—'}{summary.stale && ' · 待同步'}</Detail><Detail label="未读">{unread}</Detail><Detail label="语音播报">{voiceLabel}</Detail><Detail label="价格时段">以服务商当前计费规则为准</Detail></dl>}
          <div className="footer-panel-actions"><button disabled={runtime.preview} onClick={runtime.refresh}>重新采样</button></div>
        </>}
      </div>
    </section>}
  </footer>
}
