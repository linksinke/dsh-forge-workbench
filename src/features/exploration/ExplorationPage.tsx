import { useContext, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, FileText, FolderOpen, Plus, Radar, Send, Telescope, Users } from 'lucide-react'
import { EngineChat, EngineUiBlockedContext } from '../chat/EngineChat'
import { WorkspaceFiles, type ImportedFile } from '../mission/WorkspaceFiles'
import { missionLabels, type useOrchestrator } from '../mission/orchestrator'
import { centerOf, withMissionIdentities } from '../mission/agent-center'
import { call, native } from '../../lib/native'
import { now, uid, type AppData, type EngineStatus, type Mission } from '../../model'
import { explorationDirectory, explorationPrompt, explorationSeeds, prepareExplorationRun, researchRoles, validateExplorations, type Exploration } from './exploration'
import './exploration.css'

interface Props {
  data: AppData; engine: EngineStatus; initialSelected?: string
  persist: (fn: (state: AppData) => AppData) => Promise<void>
  update: (fn: (state: AppData) => AppData) => void; report: (text: string) => void
  control: Pick<ReturnType<typeof useOrchestrator>, 'resume' | 'busy' | 'sessions' | 'recheck'>
  onSession: (id: string) => void; onBrain: (id: string) => void
}
export function ExplorationPage({ data, engine, persist, update, report, control, onSession, onBrain, initialSelected = '' }: Props) {
  const [selected, setSelected] = useState(initialSelected || data.explorations?.[0]?.id || '')
  const item = data.explorations?.find(entry => entry.id === selected)
  const [conversationId, setConversationId] = useState(item?.sessionId || '')
  const [title, setTitle] = useState(''), [question, setQuestion] = useState(''), [sources, setSources] = useState('')
  const [horizon, setHorizon] = useState<Exploration['horizon']>('30'), [depth, setDepth] = useState<Exploration['depth']>('scan')
  const [roles, setRoles] = useState<Exploration['roles']>(researchRoles.map(role => role.id))
  const [tab, setTab] = useState<'conversation' | 'plan' | 'receipts' | 'files'>('conversation'), [busy, setBusy] = useState(false), [preview, setPreview] = useState(false)
  const locked = useRef(false), parentBlocked = useContext(EngineUiBlockedContext)
  useEffect(() => { if (initialSelected) setSelected(initialSelected) }, [initialSelected])
  useEffect(() => { setConversationId(item?.sessionId || '') }, [item?.id, item?.sessionId])
  useEffect(() => {
    if (!item) return
    setTitle(item?.title || ''); setQuestion(item?.question || ''); setSources(item?.sources || '')
    setRoles(item?.roles || researchRoles.map(role => role.id)); setHorizon(item?.horizon || '30'); setDepth(item?.depth || 'scan')
  }, [item?.id])
  const mission = data.missions.find(entry => entry.id === item?.missionId)
  const center = centerOf(data), agents = center.agents.filter(agent => agent.missionId === item?.missionId && item?.missionId)
  const receipts = center.receipts.filter(receipt => receipt.missionId === item?.missionId && item?.missionId).slice(0, 40)
  const frozen = Boolean(item?.missionId), live = Boolean(mission && ['starting','running'].includes(mission.status) && engine.status === 'running' && engine.connected !== false)
  const agentStatus = (id: string, status: string) => {
    const session = control.sessions.find(entry => entry.sessionId === id)
    if (engine.status !== 'running' || engine.connected === false || !session) return '待同步'
    if (session.running) return '运行中'
    return ({ unknown: '待同步', idle: '空闲', waiting: '待处理', ended: '执行结束', failed: '异常', cancelled: '已停止' } as Record<string,string>)[status] || '待同步'
  }
  const act = async (action: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true; setBusy(true)
    try { await action() } catch (error) { report(String(error)) } finally { locked.current = false; setBusy(false) }
  }
  const save = async () => {
    if (frozen) return item!
    if (!question.trim()) throw new Error('先说说你想研究什么，也可以直接问最近有什么值得学的')
    if (title.length > 120 || question.length > 6000 || sources.length > 6000) throw new Error('主题限120字，研究问题和来源线索各限6000字')
    const scene = data.scenes.find(entry => entry.id === 'learning') || data.scenes[0], id = item?.id || uid(), at = now()
    const record: Exploration = { id, title: title.trim() || question.trim().split('\n')[0].slice(0,55), question: question.trim(), sources: sources.trim(), horizon, depth, roles, sceneId: item?.sceneId || scene.id, directory: item?.directory || explorationDirectory(scene, id), createdAt: item?.createdAt || at, updatedAt: at }
    validateExplorations([record])
    await persist(state => ({ ...state, explorations: [record, ...(state.explorations || []).filter(entry => entry.id !== id)] }))
    setSelected(id); return record
  }
  const start = () => { void act(async () => {
    if (!native) throw new Error('浏览器可保存研究计划；实际Agent协作请在桌面客户端连接DSH后启动')
    const record = await save()
    if (!record.missionId) {
      const path = `${record.directory}\\探索任务.md`
      try { await call('read_document', { path }) }
      catch { await call('write_document', { path, content: `# ${record.title}\n\n${explorationPrompt(record)}`, expectedRevision: null }) }
    }
    let target: Mission | undefined
    await persist(state => {
      const prepared = prepareExplorationRun(state, record.id, { mission: uid(), session: uid(), request: uid() }, now())
      const named = withMissionIdentities(state, prepared.data)
      target = named.missions.find(entry => entry.id === prepared.mission.id)
      return named
    })
    if (!target) throw new Error('探索目标未保存，已停止启动')
    await control.resume(target)
    setTab('conversation'); report('已连接研究主控，可在同一段对话中继续追问；实际协作与回执自动同步')
  }) }
  const newRound = (copy = false) => {
    setSelected(''); setTitle(copy && item ? `${item.title} · 下一轮` : ''); setQuestion(copy ? item?.question || '' : ''); setSources(copy ? item?.sources || '' : '')
    setHorizon(copy ? item?.horizon || '30' : '30'); setDepth(copy ? item?.depth || 'scan' : 'scan'); setRoles(copy ? item?.roles || researchRoles.map(role => role.id) : researchRoles.map(role => role.id))
    setTab('conversation')
  }
  const importFile = (file: ImportedFile) => {
    update(state => {
      const existing = state.documents.find(doc => doc.exportedPath === file.path)
      return { ...state, documents: [{ id: existing?.id || uid(), title: file.title, body: file.body, sceneId: item!.sceneId, updatedAt: now(), exportedPath: file.path, exportedRevision: file.revision, sourceRoot: item!.directory }, ...state.documents.filter(doc => doc.id !== existing?.id)] }
    }); report('已收进文档工坊与知识空间')
  }
  return <EngineUiBlockedContext.Provider value={parentBlocked || preview}><div className="exploration-workspace">
    <aside className="exploration-library"><header><Telescope size={17}/><strong>前沿探索</strong><button title="新增探索" aria-label="新增探索" onClick={() => newRound()}><Plus size={16}/></button></header>
      <p>和研究主控聊新方向，协作、核验与学习在对话中推进。</p>
      <div className="exploration-records">{data.explorations?.length ? data.explorations.map(entry => {
        const task = data.missions.find(m => m.id === entry.missionId)
        return <button key={entry.id} className={selected === entry.id ? 'selected' : ''} onClick={() => { setSelected(entry.id); setTab('conversation') }}><strong>{entry.title}</strong><small>{task ? missionLabels[task.status] : '对话草稿'}</small></button>
      }) : <span className="exploration-empty">还没有研究方向，选个方向开始。</span>}</div>
      <div className="exploration-seeds"><small>聊聊这些 · 非实时榜单</small>{explorationSeeds.map(seed => <button key={seed.title} onClick={() => { setSelected(''); setTitle(seed.title); setQuestion(seed.question); setSources(''); setTab('conversation') }}><Radar size={14}/>{seed.title}<ArrowUpRight size={12}/></button>)}</div>
    </aside>
    <main className="exploration-main"><header className="exploration-heading"><div><small>研究主控 · 多Agent协作 · 有证据的学习</small><h2>{item?.title || '跟研究主控聊聊'}</h2></div><div className="exploration-actions">
      {!frozen && <button disabled={busy} onClick={() => { void act(async () => { await save(); report('研究对话草稿已保存') }) }}>保存对话草稿</button>}
      {mission?.status === 'verify' ? <button disabled={busy || control.busy || !native} onClick={() => { void act(() => control.recheck(mission)) }}>重新核验产物</button> : <button className="primary" disabled={busy || control.busy || live || !native} onClick={start}><Send size={13}/>{busy ? '正在准备' : live ? '研究进行中' : mission ? '恢复研究主控' : '开始研究对话'}</button>}
    </div></header>
    <nav className="exploration-tabs" aria-label="前沿探索内容">{(['conversation','receipts','files','plan'] as const).map((id, i) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{['研究对话','协作与回执','资料与产出','对话设定'][i]}</button>)}<span>{mission ? `${mission.taskCode || ''} · ${missionLabels[mission.status]}` : '对话待开始'}</span></nav>
    <section className="exploration-content">
    {tab === 'conversation' && (item?.sessionId ? <div className="exploration-direct-chat"><header><span>{conversationId && conversationId !== item.sessionId ? '当前临时查看其他会话，研究绑定保持原会话' : '研究主控会在这段对话中持续承接问题、调度协作并汇总发现。'}</span>{conversationId && conversationId !== item.sessionId && <button onClick={() => setConversationId(item.sessionId!)}>回到研究主控</button>}<button onClick={() => onSession(item.sessionId!)}>打开完整DSH对话</button></header><EngineChat engine={engine} sessionId={conversationId || item.sessionId} onSessionChange={setConversationId} visible={!preview}/></div> : <div className="exploration-welcome"><Telescope size={30}/><h3>最近有什么，值得我认真研究和学习？</h3><p>直接说你的问题。主控会按需要安排侦察、分析、质疑和学习教练，你可以随时继续追问。</p><textarea aria-label="研究开场问题" value={question} maxLength={6000} onChange={event => setQuestion(event.target.value)} placeholder="最近有哪些值得学的Agent新方法？帮我研究一下，再安排一个能上手的实践。"/><div className="exploration-role-chips">{researchRoles.filter(role => roles.includes(role.id)).map(role => <span key={role.id}>{role.name}</span>)}<button onClick={() => setTab('plan')}>调整对话设定</button></div><p>{native ? '点击上方「开始研究对话」，连接你的DSH研究主控。' : '浏览器可保存对话草稿，桌面客户端中可直接开始并持续对话。'}</p></div>)}
    {tab === 'plan' && <div className="exploration-plan"><div className="exploration-form"><label>探索主题<input aria-label="探索主题" value={title} maxLength={120} disabled={frozen} onChange={e => setTitle(e.target.value)}/></label><label>想弄清的问题<textarea aria-label="研究问题" value={question} maxLength={6000} disabled={frozen} onChange={e => setQuestion(e.target.value)} placeholder="例如：最近有哪些Agent记忆新方法值得我学？比较可靠性和本地实践成本。"/></label><label>已有来源或线索<textarea aria-label="来源线索" value={sources} maxLength={6000} disabled={frozen} onChange={e => setSources(e.target.value)} placeholder="可贴官网、论文、仓库链接或已有资料路径"/></label><div className="exploration-options"><label>观察窗口<select aria-label="观察窗口" value={horizon} disabled={frozen} onChange={e => setHorizon(e.target.value as Exploration['horizon'])}><option value="7">最近7天</option><option value="30">最近30天</option><option value="90">最近90天</option></select></label><label>研究深度<select aria-label="研究深度" value={depth} disabled={frozen} onChange={e => setDepth(e.target.value as Exploration['depth'])}><option value="scan">方向扫描 · 6个主要来源</option><option value="deep">深度比较 · 12个主要来源</option></select></label></div></div>
      <div className="exploration-team"><h3><Users size={15}/>协作分工</h3>{researchRoles.map(role => <label key={role.id}><input type="checkbox" checked={roles.includes(role.id)} disabled={frozen} onChange={e => setRoles(current => e.target.checked ? [...current,role.id] : current.filter(id => id !== role.id))}/><span><strong>{role.name}</strong><small>{role.purpose}</small></span></label>)}<p>选择2～4种职责，由主控协调；实际启动的节点以官方会话为准。联网或子Agent不可用时如实报告限制。</p><h3><FileText size={15}/>研究交付</h3><p>研究简报、来源证据、学习路线、最小实验、实际协作记录。</p>{frozen && <button onClick={() => newRound(true)}>以此创建下一轮研究</button>}{!native && <p>当前为浏览器预览，可保存计划；实际研究在桌面客户端启动。</p>}</div></div>}
    {tab === 'receipts' && <div className="exploration-receipts"><div className="exploration-run-actions">{item?.sessionId && <><button onClick={() => onSession(item.sessionId!)}>打开完整DSH对话</button><button onClick={() => onBrain(item.sessionId!)}>在指令台跟踪</button></>}<span>实际发现 {agents.filter(agent => agent.role === 'branch').length} 个协作分支</span></div>{mission?.lastError && <p className="error-text">{mission.lastError}</p>}{mission?.verification && <p>产物核验：{mission.verification.summary}</p>}<div className="exploration-agents">{agents.map(agent => <button key={agent.sessionId} onClick={() => onSession(agent.sessionId)}><i className={agentStatus(agent.sessionId, agent.status) === '运行中' ? 'running' : ''}/><span>{agent.name}</span><small>{agentStatus(agent.sessionId, agent.status)}</small></button>)}</div>{receipts.length ? receipts.map(receipt => <article key={receipt.id}><small>{new Date(receipt.createdAt).toLocaleTimeString('zh-CN')} · {center.agents.find(agent => agent.sessionId === receipt.sessionId)?.name || '研究主控'}</small><p>{receipt.summary}</p></article>) : <p className="exploration-empty">尚无实际执行回执。保存计划不会生成虚构的运行节点。</p>}{item?.sessionId && <div className="exploration-chat"><EngineChat engine={engine} sessionId={conversationId || item.sessionId} onSessionChange={setConversationId} visible={!preview}/></div>}</div>}
    {tab === 'files' && (item ? <div className="exploration-files"><header><FolderOpen size={15}/><span title={item.directory}>{item.directory}</span><button disabled={!native} onClick={() => { void call('open_path',{path:item.directory}).catch(error => report(String(error))) }}>打开目录</button></header><p>报告由实际执行产出；文件存在与内容可信度分别核验，待核实的结论继续保留。</p><WorkspaceFiles directory={item.directory} revision={`${mission?.updatedAt || ''}:${receipts[0]?.id || ''}`} report={report} onImport={importFile} onPreviewChange={setPreview}/></div> : <p className="exploration-empty">先保存方向，再关联独立的研究资源目录。</p>)}
    </section></main></div></EngineUiBlockedContext.Provider>
}
