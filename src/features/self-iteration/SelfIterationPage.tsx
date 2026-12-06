import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { CodeXml, FolderOpen, Play, Settings2, RefreshCw, Undo2 } from 'lucide-react'
import { EngineChat, EngineUiBlockedContext } from '../chat/EngineChat'
import { useTracking } from '../mission/WorkTracking'
import { messageKey, messagePhases } from '../mission/work-ledger'
import type { EngineSession } from '../mission/orchestrator'
import { call, native, rpc } from '../../lib/native'
import { now, uid, type AppData, type EngineStatus } from '../../model'
import { iterationService, reserveIteration, type IterationProject, type IterationRun, type PreparedIteration } from './self-iteration'
import './self-iteration.css'

interface LivePreview { prepared: boolean; directory: string; source?: string; checkpoints?: { id: string; action: string; at: string; changed: number }[]; changed?: number }

export function SelfIterationPage({ data, engine, sessions, report, onSession }: { data: AppData; engine: EngineStatus; sessions: EngineSession[]; report: (text: string) => void; onSession: (id: string) => void }) {
  const tracking = useTracking()
  const parentBlocked = useContext(EngineUiBlockedContext)
  const [project, setProject] = useState<IterationProject | undefined>(data.selfIteration?.project)
  const [settings, setSettings] = useState(!data.selfIteration?.project), [goal, setGoal] = useState(''), [mode, setMode] = useState<IterationRun['mode']>('change')
  const [selected, setSelected] = useState(data.selfIteration?.runs[0]?.id || ''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<LivePreview>()
  const locked = useRef(false), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let active = true
    if (!data.selfIteration?.project && native) void call<IterationProject>('self_iteration', { action: 'inspect' }).then(value => { if (active) setProject(previous => previous || value) }).catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [data.selfIteration?.project])
  const start = useMemo(() => iterationService({ current: tracking.current, persist: tracking.persist, rpc,
    prepare: run => call<PreparedIteration>('self_iteration', { action: 'prepare', project: run.project, runId: run.id, goal: run.goal, mode: run.mode }), send: tracking.send,
  }), [tracking])
  async function act(job: () => Promise<void>) {
    if (locked.current) return
    locked.current = true; setBusy(true); setError('')
    try { await job() } catch (reason) { if (mounted.current) setError(String(reason)) }
    finally { locked.current = false; if (mounted.current) setBusy(false) }
  }
  async function save() {
    const saved = await call<IterationProject>('self_iteration', { action: 'configure', project })
    await tracking.persist(state => ({ ...state, selfIteration: { ...(state.selfIteration || { runs: [] }), project: saved } }))
    if (mounted.current) { setProject(saved); setSettings(false) }
    report('自我研发工程已绑定，后续每轮使用独立候选副本')
  }
  async function create() {
    const id = uid()
    await tracking.persist(state => reserveIteration(state, { id, goal, mode, at: now() }))
    if (mounted.current) { setSelected(id); setGoal('') }
    await start(id)
    report('迭代目标已投递，执行和验证结果以专用会话为准')
  }
  const runs = data.selfIteration?.runs || [], run = runs.find(item => item.id === selected)
  useEffect(() => {
    let active = true; setPreview(undefined)
    if (native && run?.directory) void call<LivePreview>('self_iteration', { action: 'preview-status', project: run.project, runId: run.id }).then(value => { if (active) setPreview(value) }).catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [run?.id, run?.directory])
  async function previewAction(action: 'prepare' | 'sync' | 'rollback') {
    if (!run) return
    const value = await call<LivePreview>('self_iteration', { action: `preview-${action}`, project: run.project, runId: run.id })
    if (mounted.current) setPreview(value)
    report(action === 'prepare' ? '独立实时预览已准备；按启动命令打开后，可持续同步前端改动' : action === 'rollback' ? '已恢复前一个检查点；本次恢复也保留了版本' : `前端验证通过，已同步 ${value.changed || 0} 个文件到独立预览`)
  }
  const recovered = run && data.restartRecovery?.records.filter(item => item.sessionId === run.sessionId && item.requestId).at(-1)
  const message = run && data.workLedger?.messages.find(item => item.id === messageKey(run.sessionId, recovered?.requestId || run.requestId))
  const running = run && sessions.some(item => item.sessionId === run.sessionId && item.running)
  const status = running ? '正在执行' : message?.phase === 'ended' ? '本轮结束 · 等待核验' : message ? messagePhases[message.phase] : run?.directory ? '候选已准备 · 等待投递' : '待准备候选'
  const connected = native && engine.status === 'running' && engine.connected !== false
  return <EngineUiBlockedContext.Provider value={parentBlocked || settings}>
    <section className="self-iteration-page">
      <header className="self-iteration-heading"><div><h1><CodeXml size={21}/>自我研发</h1><p>选择“修改副本并验证”可由程序自主改进代码、执行测试和复盘；下次打开会恢复未完成任务。</p></div><button onClick={() => setSettings(value => !value)} disabled={busy}><Settings2 size={15}/>工程绑定</button></header>
      {error && <p className="self-iteration-error" role="alert">{error}</p>}
      {settings && <form className="self-project" onSubmit={event => { event.preventDefault(); void act(save) }}>
        <h2>关联工程</h2><p>首次保存会在设计工程中建立自我迭代入口。目录可以调整，已有迭代保留原绑定。</p>
        {(['source', 'design', 'build'] as const).map(key => <label key={key}>{({ source: '源码工程', design: '设计工程', build: '构建工程' })[key]}<input aria-label={`${({ source: '源码工程', design: '设计工程', build: '构建工程' })[key]}目录`} value={project?.[key] || ''} onChange={event => setProject({ ...(project || { source: '', design: '', build: '', control: '' }), [key]: event.target.value })} placeholder="完整目录地址" disabled={busy}/></label>)}
        <button type="submit" disabled={!native || busy || !project?.source || !project?.design || !project?.build}>{busy ? '正在准备…' : '保存工程绑定'}</button>
      </form>}
      <div className="self-iteration-body">
        <aside className="self-iteration-tasks">
          <form onSubmit={event => { event.preventDefault(); void act(create) }}><label htmlFor="self-goal">这次想优化什么</label><textarea id="self-goal" value={goal} onChange={event => setGoal(event.target.value)} maxLength={8000} placeholder="例如：分析指令台启动缓慢的原因，提出可验证的改进" disabled={busy}/><label>执行范围<select aria-label="迭代模式" value={mode} onChange={event => setMode(event.target.value as IterationRun['mode'])} disabled={busy}><option value="analyze">先分析与设计</option><option value="change">修改副本并验证</option></select></label><button type="submit" disabled={!connected || busy || !data.selfIteration?.project || !goal.trim()}><Play size={14}/>{busy ? '正在准备与投递…' : '开始迭代'}</button><small>{!native ? '请在桌面程序中绑定并执行，浏览器不读取本机工程。' : !connected ? '连接引擎后可启动任务。' : '读取、编辑和命令能力以本会话实际工具及权限为准。'}</small></form>
          <h2>迭代记录 <span>{runs.length}</span></h2><div className="self-run-list">{runs.map(item => <button key={item.id} className={selected === item.id ? 'selected' : ''} title={item.goal} onClick={() => setSelected(item.id)}><strong>{item.goal}</strong><small>{new Date(item.createdAt).toLocaleString('zh-CN')} · {item.mode === 'analyze' ? '分析' : '修改与验证'}</small></button>)}{!runs.length && <p>描述一个目标，开始第一轮。</p>}</div>
        </aside>
        <main className="self-iteration-work">
          {!run ? <div className="self-iteration-empty"><CodeXml size={38}/><h2>让改进有依据，也有验证</h2><p>每轮保存目标、候选副本和专用会话。修改原工程与更新程序通过后续核验流程进行。</p></div> : <>
            <header className="self-run-heading"><div><strong title={run.goal}>{run.goal}</strong><span role="status">{status}</span></div><div><button disabled={!connected || busy} onClick={() => { void act(() => start(run.id)) }}>核对投递</button>{run.sessionVerified && <button onClick={() => onSession(run.sessionId)}>完整对话</button>}{run.directory && <button disabled={!native} onClick={() => { void call('open_path', { path: run.directory }).catch(reason => report(String(reason))) }}><FolderOpen size={14}/>候选文件</button>}</div></header>
            {run.directory && <p className="self-candidate-path" title={run.directory}>{run.directory}</p>}
            {run.directory && <details className="self-live-preview"><summary>实时验证与恢复 {preview?.checkpoints?.length ? `· ${preview.checkpoints.length} 个检查点` : ''}</summary>
              <p>前端改动通过类型与构建检查后，才同步到独立预览。候选、原工程与正式程序分别保留。</p>
              <div><button disabled={!native || busy} onClick={() => { void act(() => previewAction('prepare')) }}>准备实时预览</button><button disabled={!native || busy || !preview?.prepared || run.mode !== 'change' || running} onClick={() => { void act(() => previewAction('sync')) }}><RefreshCw size={14}/>验证并同步</button><button disabled={!native || busy || !preview?.checkpoints?.length} onClick={() => { void act(() => previewAction('rollback')) }}><Undo2 size={14}/>恢复上一检查点</button></div>
              {preview?.source && <><p>首次在 PowerShell 中执行以下命令；之后前端同步会自动刷新开发窗口。运行库按发行清单独立复制一次，后续复用。</p><code>{`& '${run.project.source.replaceAll("'", "''")}\\scripts\\dev-windows.ps1' -BuildRoot '${run.project.build.replaceAll("'", "''")}' -PreviewRun '${run.id}' -PrepareRuntime`}</code><p>只验证界面时，可将 -PrepareRuntime 换成 -BrowserOnly，免复制运行库。</p></>}
              <small>首次使用及 Rust、权限、引擎或依赖调整需构建原生壳。纯浏览器预览不具备桌面能力；当前正式 EXE 不会被热替换。{busy ? ' 正在处理，请等待校验回执…' : ''}</small>
            </details>}
            {run.sessionVerified ? <div className="self-iteration-chat"><EngineChat scope="self-iteration" engine={engine} sessionId={run.sessionId} visible={!settings} /></div> : <div className="self-iteration-empty"><p>准备隔离副本与专用会话后，在这里查看实际执行。</p><p>若准备中断，保留现场；可核对同一标识，不自动生成另一份任务。</p></div>}
            <footer>会话结束不等于验证通过；本入口不自动合并代码或发布程序。</footer>
          </>}
        </main>
      </div>
    </section>
  </EngineUiBlockedContext.Provider>
}
