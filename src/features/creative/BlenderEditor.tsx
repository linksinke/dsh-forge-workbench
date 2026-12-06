import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { call, native } from '@/lib/native'
import { creativeMessage, isActiveJob, jobStates, type Job, type Recipe, type Work } from './creative-service'

const SceneViewport = lazy(() => import('./SceneViewport').then(module => ({ default: module.SceneViewport })))

export function BlenderEditor({ work, sceneId, onChange, onPrepare, onSettings, onError }: { work: Work; sceneId: string; onChange: (recipe: Recipe) => void; onPrepare: (jobId: string, recipe: Recipe) => Promise<void>; onSettings: () => void; onError: (error: string) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]), [selected, setSelected] = useState(''), [next, setNext] = useState<string | null>(null)
  const [status, setStatus] = useState<{ configured: boolean; enabled: boolean; lockHeld: boolean }>()
  const [preview, setPreview] = useState(''), [busy, setBusy] = useState(false), [scale, setScale] = useState(1), [path, setPath] = useState('')
  const [mode, setMode] = useState<'view' | 'still'>('view'), [glb, setGlb] = useState<string>()
  const alive = useRef(true), loading = useRef(false), selectedRef = useRef('')
  selectedRef.current = selected
  const spec = work.draft as Recipe
  const job = jobs.find(j => j.id === selected)
  const pendingId = work.jobs.at(-1)?.id
  async function refresh(after?: string) {
    if (!native || loading.current) return
    loading.current = true
    try {
      const [ability, result] = await Promise.all([
        call<typeof status>('creative_command', { action: 'status', input: {}, sceneId }),
        call<{ jobs: Job[]; next: string | null }>('creative_command', { action: 'list', input: after ? { after } : {}, sceneId, expectedDirectory: work.workspace }),
      ])
      if (!alive.current) return
      setStatus(ability); setJobs(previous => [...previous.filter(p => !result.jobs.some(j => j.id === p.id)), ...result.jobs]); if (after || !next) setNext(result.next)
      const extraId = selectedRef.current || pendingId
      if (extraId && !result.jobs.some(j => j.id === extraId)) {
        const original = await call<Job>('creative_command', { action: 'job', input: { job: extraId }, sceneId, expectedDirectory: work.workspace }).catch(() => undefined)
        if (original && alive.current) setJobs(previous => [...previous.filter(j => j.id !== original.id), original])
      }
      if (!selectedRef.current && result.jobs.length) setSelected(pendingId && result.jobs.some(j => j.id === pendingId) ? pendingId : result.jobs.at(-1)!.id)
    } catch (error) { if (alive.current) onError(creativeMessage(error)) }
    finally { loading.current = false }
  }
  useEffect(() => {
    alive.current = true
    void refresh()
    const tick = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 3000)
    return () => { alive.current = false; clearInterval(tick) }
  }, [work.id, work.workspace])
  useEffect(() => {
    let active = true
    setPreview('')
    if (job?.state === 'completed') void call<{ image: string }>('creative_command', { action: 'preview', input: { job: job.id }, sceneId, expectedDirectory: work.workspace }).then(value => { if (active) setPreview(value.image) }).catch(error => { if (active) onError(creativeMessage(error)) })
    return () => { active = false }
  }, [job?.id, job?.state])
  // 配方作业的 GLB 在作业产物目录：由原生侧按作业记录校验后读取，页面只拿 base64。
  useEffect(() => {
    let active = true
    setGlb(undefined)
    if (job?.state === 'completed' && native) {
      void call<{ data: string }>('creative_artifact', { job: job.id })
        .then(value => { if (active) setGlb(value.data) })
        .catch(() => { if (active) setGlb(undefined) })
    }
    return () => { active = false }
  }, [job?.id, job?.state])
  async function generate(retry = false) {
    if (busy) return
    setBusy(true)
    try {
      const id = retry && pendingId ? pendingId : crypto.randomUUID()
      const recipe = retry ? work.jobs.find(j => j.id === id)!.recipe : spec
      if (!retry) await onPrepare(id, recipe)
      if (!alive.current) return
      const result = await call<Job>('creative_command', { action: 'submit', input: { request: id, recipe }, sceneId, expectedDirectory: work.workspace })
      if (alive.current) { setJobs(old => [...old.filter(j => j.id !== result.id), result]); setSelected(result.id); void refresh() }
    } catch (error) { onError(creativeMessage(error)) }
    finally { if (alive.current) setBusy(false) }
  }
  async function configure() {
    setBusy(true)
    try { await call('creative_command', { action: 'configure', input: { blender: path }, sceneId }); await refresh() }
    catch (error) { onError(creativeMessage(error)) }
    finally { setBusy(false) }
  }
  return <div className="blender-editor">
    <div className="blender-controls">
      <div className="creative-ability"><span>{!native ? '浏览器预览 · 建模需桌面程序' : !status ? '正在核对Blender状态' : !status.configured ? '程序位置待配置' : !status.enabled ? '执行开关已关闭' : status.lockHeld ? '执行器正忙' : 'Blender可用'}</span><button onClick={onSettings}>执行设置</button><button onClick={() => { void refresh() }}>刷新</button></div>
      {native && status && !status.configured && <div className="creative-configure"><input aria-label="Blender程序位置" placeholder="选择安装目录中的 blender.exe 路径" value={path} onChange={e => setPath(e.target.value)} /><button disabled={!path || busy} onClick={() => { void configure() }}>保存程序位置</button></div>}
      <div className="drawing-object-fields">
        <label>配方<select value={spec.shape} onChange={e => onChange({ ...spec, shape: e.target.value as Recipe['shape'] })}><option value="box">长方体</option><option value="cylinder">椭圆柱</option></select></label>
        {(['width', 'depth', 'height', 'bevel'] as const).map(key => <label key={key}>{({ width: '宽（米）', depth: '深（米）', height: '高（米）', bevel: '圆角（米）' })[key]}<input type="number" step="0.05" min={key === 'bevel' ? 0 : .05} max={key === 'bevel' ? Math.min(spec.width, spec.depth, spec.height) / 4 : 20} value={spec[key]} onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange({ ...spec, [key]: n }) }} /></label>)}
        <label>颜色<input type="color" value={spec.color} onChange={e => onChange({ ...spec, color: e.target.value })} /></label>
        <button className="button primary" disabled={!native || busy || !status?.configured || !status?.enabled || status.lockHeld || Boolean(pendingId && !jobs.some(j => j.id === pendingId))} onClick={() => { void generate() }}>生成新版本</button>
      </div>
      {pendingId && !jobs.some(j => j.id === pendingId) && <p className="creative-note">有一条已保存的提交意图，尚未查到作业回执。<button disabled={busy || !native} onClick={() => { void generate(true) }}>核对原请求</button></p>}
    </div>
    <div className="agent-tabs" role="tablist" aria-label="作业视图">
      {(['view', 'still'] as const).map(key => <button key={key} role="tab" aria-selected={mode === key} onClick={() => setMode(key)}>{({ view: '三维视图', still: '静帧预览' })[key]}</button>)}
    </div>
    {mode === 'view'
      ? <Suspense fallback={<div className="scene-empty">正在加载三维视图…</div>}><SceneViewport glbBase64={glb} onError={onError} /></Suspense>
      : <>
        <div className="blender-preview">
          {preview ? <img src={preview} alt="Blender静态渲染预览，待人工审稿" style={{ transform: `scale(${scale})` }} /> : <div className="creative-empty"><strong>{job ? jobStates[job.state] || job.state : '从参数生成第一份三维初稿'}</strong><p>源稿 .blend、PNG预览、GLB导出会保留在作品工作目录。</p><span>当前为静态渲染预览</span></div>}
        </div>
        <div className="creative-preview-actions"><button onClick={() => setScale(s => Math.max(.5, s - .25))}>缩小预览</button><button onClick={() => setScale(1)}>适应窗口</button><button onClick={() => setScale(s => Math.min(3, s + .25))}>放大预览</button></div>
      </>}
    <section className="creative-task-drawer"><header><strong>建模任务</strong><span>当前程序工作区 · {jobs.length} 项</span></header>
      <div className="creative-job-list">{jobs.map(item => <button className={item.id === selected ? 'selected' : ''} key={item.id} onClick={() => setSelected(item.id)}><span>{item.recipe.shape === 'box' ? '长方体' : '椭圆柱'} · {item.id.slice(0, 8)}</span><small>{jobStates[item.state] || item.state}</small></button>)}{next && <button onClick={() => { void refresh(next) }}>继续加载任务</button>}</div>
      {job && <div className="creative-job-details"><span>{job.cancelRequested && isActiveJob(job) ? '正在停止' : jobStates[job.state]}</span>{job.reason && <span>{job.reason}</span>}{isActiveJob(job) && <button disabled={busy || job.cancelRequested} onClick={() => { setBusy(true); void call<Job>('creative_command', { action: 'cancel', input: { job: job.id }, sceneId, expectedDirectory: work.workspace }).then(result => { if (alive.current) setJobs(old => old.map(j => j.id === result.id ? result : j)) }).catch(error => onError(creativeMessage(error))).finally(() => setBusy(false)) }}>停止任务</button>}{job.output && <button onClick={() => { void call('open_path', { path: job.output }).catch(error => onError(creativeMessage(error))) }}>打开产物目录</button>}{job.artifacts?.map(file => <span className="creative-artifact" key={file.name}>{file.name} · {Math.ceil(file.bytes / 1024)} KB</span>)}</div>}
      {!jobs.length && <p className="creative-note">尚无实际建模作业。</p>}
    </section>
  </div>
}
