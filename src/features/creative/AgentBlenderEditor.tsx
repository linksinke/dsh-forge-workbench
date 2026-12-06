import { useEffect, useMemo, useRef, useState } from 'react'
import { Box, FolderOpen, MonitorPlay, RefreshCw, Save, Sparkles, X } from 'lucide-react'
import { call, native } from '@/lib/native'
import { catalog, workAsset, type AgentDraft, type Version, type Work } from './creative-service'
import { SceneViewport } from './SceneViewport'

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
  const [glb, setGlb] = useState<string>()
  const [syncedAt, setSyncedAt] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const [shell, setShell] = useState<{ open: boolean; embedded: boolean; pid: number }>()
  const lastWork = useRef(work.id)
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
      .then(asset => { if (alive) { setGlb(asset.data); setSyncedAt(asset.modifiedAt) } })
      .catch(() => { if (alive) { setGlb(undefined); setSyncedAt('') } })
    return () => { alive = false }
  }, [directory, work.id, work.revision, versionKey])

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
      if (asset) { setGlb(asset.data); setSyncedAt(asset.modifiedAt) }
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
    <div className="creative-ability">
      <span>{ready ? 'Agent 建模 · 引擎已连接' : 'Agent 建模 · 需要桌面程序与运行中的引擎'}</span>
      <button disabled={busy || !ready || !prompt.trim()} onClick={() => { void run(() => onSend(prompt)) }}><Sparkles size={14} />交给 Agent 生成</button>
      <button disabled={busy} onClick={() => { void sync() }}><RefreshCw size={14} />同步 Blender</button>
    </div>
    <label className="agent-prompt">建模需求
      <textarea maxLength={4000} value={prompt} placeholder="例如：做一座低多边形浮空岛，一棵树、几块漂浮岩石，夜空冷色，出一张 1200px 预览和 GLB"
        onChange={event => onChange({ prompt: event.target.value })} />
    </label>
    <div className="agent-actions">
      <button disabled={busy} onClick={() => { void run(onCommit) }}><Save size={14} />记录版本</button>
      {native && <button disabled={busy} onClick={() => { void call('open_path', { path: folder }).catch(error => onError(String(error))) }}><FolderOpen size={14} />打开产物目录</button>}
      <span className="creative-note">{syncedAt ? `三维视图同步于 ${new Date(syncedAt).toLocaleTimeString('zh-CN')}` : '产物：preview.png / model.glb / scene.blend'}</span>
    </div>
    <div className="agent-tabs" role="tablist" aria-label="建模视图">
      {(['view', 'native', 'still', 'files'] as const).map(key => <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{({ view: '三维视图', native: '原生窗口', still: '静帧预览', files: '产物' })[key]}</button>)}
    </div>
    {tab === 'view' && <SceneViewport glbBase64={glb} onError={onError} />}
    {tab === 'native' && <div className="native-shell">
      <div className="native-stage" ref={stage}>
        {!shell?.open && <div className="scene-empty">点「嵌入 Blender」把本机 Blender 的原生窗口挂到这个区域，打开的是本作品的 scene.blend。切换作品会先关闭它；退出程序前也请先点「关闭 Blender」</div>}
      </div>
      <div className="scene-toolbar">
        <button type="button" disabled={busy || !native} onClick={() => { void run(attachBlender) }}><MonitorPlay size={14} />嵌入 Blender</button>
        <button type="button" disabled={busy || !shell?.open} onClick={() => { void run(detachBlender) }}><X size={14} />关闭 Blender</button>
        <span>{shell?.open ? (shell.embedded ? `已嵌入 · pid ${shell.pid}` : '窗口在外部，未能嵌入') : '未启动'}</span>
      </div>
    </div>}
    {tab === 'still' && (preview
      ? <div className="blender-preview"><img src={`data:${preview.mime};base64,${preview.data}`} alt="Agent 建模预览，待人工审稿" /></div>
      : <div className="creative-empty"><Box size={42} /><h2>还没有可审稿的静帧</h2><p>写下需求交给 Agent，生成完成后点「同步 Blender」，再「记录版本」把这一版固化成可回看的预览。</p><small>Agent 使用本机 Blender 渲染，预览不会自动代替人工审稿</small></div>)}
    {tab === 'files' && <div className="creative-file-actions">
      <p className="creative-note" title={folder}>产物目录：{folder}</p>
      {artifacts.length
        ? artifacts.map(file => <span className="creative-artifact" key={file.name}>{file.name} · {Math.ceil(file.bytes / 1024)} KB</span>)
        : <span className="creative-note">尚未记录版本，或产物还没生成。</span>}
      {version && <p className="creative-note">版本 {work.versions.length} · {new Date(version.createdAt).toLocaleString('zh-CN')}</p>}
    </div>}
  </div>
}
