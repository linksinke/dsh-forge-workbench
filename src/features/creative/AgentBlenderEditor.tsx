import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Box, FolderOpen, MonitorPlay, RefreshCw, Save, Sparkles, X } from 'lucide-react'
import { call, native } from '@/lib/native'
import { catalog, workAsset, type AgentDraft, type Version, type Work } from './creative-service'
const SceneViewport = lazy(() => import('./SceneViewport').then(module => ({ default: module.SceneViewport })))

/**
 * Agent 建模：需求交给该作品的建模对话，Agent 用本机 Blender 在工作区生成
 * preview.png / model.glb / scene.blend，页面里直接用三维视口查看并与版本对齐。
 */
export function AgentBlenderEditor({ work, directory, ready, onChange, onSend, onCommit, onReload, onError }: {
  work: Work
  directory: string
  ready: boolean
  onChange: (draft: Work['draft']) => void
  onSend: (prompt: string) => Promise<void>
  onCommit: () => Promise<unknown>
  onReload: () => Promise<unknown>
  onError: (message: string) => void
}) {
  const draft = work.draft as AgentDraft
  const prompt = typeof draft?.prompt === 'string' ? draft.prompt : ''
  const [version, setVersion] = useState<Version>()
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'view' | 'still' | 'files' | 'native'>('view')
  const [editing, setEditing] = useState(false)
  const [glb, setGlb] = useState<string>()
  const [syncedAt, setSyncedAt] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const [shell, setShell] = useState<{ open: boolean; embedded: boolean; pid: number }>()
  const lastWork = useRef(work.id)
  const lastSha = useRef('')
  const last = work.versions.at(-1)
  const versionKey = useMemo(() => work.versions.map(item => item.id).join(','), [work.versions])
  const folder = `${directory}\\creative\\works\\${work.id}`

  useEffect(() => {
    let alive = true
    setVersion(undefined)
    if (!last) return
    void catalog<Version>(directory, 'version', { workId: work.id, versionId: last.id })
      .then(value => { if (alive) setVersion(value) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [directory, work.id, last?.id, versionKey])

  useEffect(() => {
    let alive = true
    if (!native) return
    workAsset(directory, work.id, 'model.glb')
      .then(asset => { if (alive) { lastSha.current = asset.sha256; setGlb(asset.data); setSyncedAt(asset.modifiedAt) } })
      .catch(() => { if (alive) { setGlb(undefined); setSyncedAt('') } })
    return () => { alive = false }
  }, [directory, work.id, work.revision, versionKey])

  // Agent 发布后产物会变：每 4 秒对一次哈希，页面在后台时不打扰。
  useEffect(() => {
    if (!native) return
    let alive = true
    let timer = 0
    const poll = async () => {
      if (!alive) return
      if (document.visibilityState === 'visible') {
        try {
          const asset = await workAsset(directory, work.id, 'model.glb')
          if (alive && asset.sha256 && asset.sha256 !== lastSha.current) {
            lastSha.current = asset.sha256
            setGlb(asset.data)
            setSyncedAt(asset.modifiedAt)
          }
        } catch { /* 还没有产物 */ }
      }
      if (alive) timer = window.setTimeout(poll, 4000)
    }
    timer = window.setTimeout(poll, 4000)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [directory, work.id])

  useEffect(() => () => { void call('blender_shell_visible', { show: false }).catch(() => undefined) }, [])
  // 切换作品时前台 Blender 还开着上一个作品的 scene.blend，必须收掉，否则会写错文件。
  useEffect(() => {
    if (lastWork.current === work.id) return
    lastWork.current = work.id
    setShell(undefined)
    setTab('view')
    void call('blender_shell_close').catch(() => undefined)
  }, [work.id])

  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await task() } catch (error) { onError(String(error).replace(/^Error: /, '')) } finally { setBusy(false) }
  }

  async function sync() {
    await run(async () => {
      await onReload()
      if (!native) return
      const asset = await workAsset(directory, work.id, 'model.glb').catch(() => undefined)
      if (asset) { lastSha.current = asset.sha256; setGlb(asset.data); setSyncedAt(asset.modifiedAt) }
      else { setGlb(undefined); setSyncedAt('') }
    })
  }

  /** 页面占位区域的物理像素矩形；嵌入的 Blender 窗口按它摆放。 */
  function stageRect() {
    const element = stage.current
    if (!element) return undefined
    const rect = element.getBoundingClientRect()
    const ratio = window.devicePixelRatio || 1
    return {
      x: Math.round(rect.left * ratio),
      y: Math.round(rect.top * ratio),
      width: Math.round(rect.width * ratio),
      height: Math.round(rect.height * ratio),
    }
  }

  async function attachBlender() {
    const rect = stageRect()
    if (!rect) throw new Error('视口区域还没准备好')
    const info = await call<{ open: boolean; embedded: boolean; pid: number }>('blender_shell_open', {
      blendPath: `${folder}\\scene.blend`,
      ...rect,
    })
    setShell(info)
    if (info.open && !info.embedded) throw new Error('Blender 窗口已启动，但没能挂进页面；可稍后重试，或点关闭后用外部窗口查看')
  }

  async function detachBlender() {
    await call('blender_shell_close').catch(() => undefined)
    setShell(undefined)
  }

  useEffect(() => {
    if (tab !== 'native') {
      void call('blender_shell_visible', { show: false }).catch(() => undefined)
      return
    }
    if (!shell?.open) return
    let stopped = false
    let last = ''
    let timer = 0
    const tick = () => {
      if (stopped) return
      const rect = stageRect()
      if (rect) {
        const key = `${rect.x},${rect.y},${rect.width},${rect.height}`
        if (key !== last) {
          last = key
          void call('blender_shell_bounds', rect).catch(() => undefined)
        }
      }
      timer = window.setTimeout(tick, 160)
    }
    void call('blender_shell_visible', { show: true }).catch(() => undefined)
    tick()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [tab, shell?.open])

  const preview = version?.preview
  const artifacts = version?.artifacts || []

  return <div className="blender-editor agent-editor">
    <div className="agent-bar">
      <div className="agent-tabs" role="tablist" aria-label="建模视图">
        {(['view', 'native', 'still', 'files'] as const).map(key => <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{({ view: '三维', native: '原生', still: '静帧', files: '产物' })[key]}</button>)}
      </div>
      <div className="agent-bar-actions">
        {!ready && <span className="agent-warn">引擎未就绪</span>}
        {tab === 'native' && !shell?.open && <button title="嵌入 Blender 原生窗口" disabled={busy || !native} onClick={() => { void run(attachBlender) }}><MonitorPlay size={15} /></button>}
        {shell?.open && <button title="关闭 Blender" disabled={busy} onClick={() => { void run(detachBlender) }}><X size={15} /></button>}
        <button title="交给 Agent 生成" disabled={busy || !ready} onClick={() => { if (!prompt.trim()) { setEditing(true); return } void run(() => onSend(prompt)) }}><Sparkles size={15} /></button>
        <button title="同步 Blender 产物" disabled={busy} onClick={() => { void sync() }}><RefreshCw size={15} /></button>
        <button title="记录版本" disabled={busy} onClick={() => { void run(onCommit) }}><Save size={15} /></button>
        {native && <button title="打开产物目录" disabled={busy} onClick={() => { void call('open_path', { path: folder }).catch(error => onError(String(error))) }}><FolderOpen size={15} /></button>}
      </div>
    </div>
    <div className={`agent-prompt-row${editing ? ' editing' : ''}`}>
      {editing
        ? <textarea autoFocus maxLength={4000} value={prompt} placeholder="例如：做一座低多边形浮空岛，一棵树、几块漂浮岩石，夜空冷色，出 1024px 预览和 GLB"
            onChange={event => onChange({ prompt: event.target.value })} onBlur={() => setEditing(false)} />
        : <button className="agent-prompt-chip" title={prompt || '写需求'} onClick={() => setEditing(true)}>{prompt || '写需求，交给 Agent 生成…'}</button>}
    </div>
    {tab === 'view' && <Suspense fallback={<div className="scene-empty">正在加载三维视图…</div>}><SceneViewport glbBase64={glb} onError={onError} /></Suspense>}
    {tab === 'native' && <div className="native-shell">
      <div className="native-stage" ref={stage}>
        {!shell?.open && <div className="scene-empty">点顶部「嵌入」把本机 Blender 的原生窗口挂到这里，打开的是本作品的 scene.blend。切换作品会自动关闭；退出程序前请先关掉它</div>}
      </div>
      <div className="agent-status">{shell?.open ? (shell.embedded ? `已嵌入 Blender · pid ${shell.pid}` : 'Blender 窗口在外部，未能嵌入') : (syncedAt ? `产物更新于 ${new Date(syncedAt).toLocaleTimeString('zh-CN')}` : '尚未生成产物')}</div>
    </div>}
    {tab === 'still' && (preview
      ? <div className="blender-preview"><img src={`data:${preview.mime};base64,${preview.data}`} alt="Agent 建模预览，待人工审稿" /></div>
      : <div className="creative-empty"><Box size={42} /><h2>还没有可审稿的静帧</h2><p>写需求交给 Agent，生成后点「记录版本」把这一版固化成可回看的预览。</p></div>)}
    {tab === 'files' && <div className="creative-file-actions">
      <p className="creative-note" title={folder}>产物目录：{folder}</p>
      {artifacts.length
        ? artifacts.map(file => <span className="creative-artifact" key={file.name}>{file.name} · {Math.ceil(file.bytes / 1024)} KB</span>)
        : <span className="creative-note">尚未记录版本，或产物还没生成。</span>}
      {version && <p className="creative-note">版本 {work.versions.length} · {new Date(version.createdAt).toLocaleString('zh-CN')}</p>}
    </div>}
  </div>
}
