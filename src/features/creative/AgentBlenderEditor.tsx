import { useEffect, useMemo, useState } from 'react'
import { Box, FolderOpen, RefreshCw, Save, Sparkles } from 'lucide-react'
import { call, native } from '@/lib/native'
import { catalog, type AgentDraft, type Version, type Work } from './creative-service'

/**
 * Agent 建模：需求交给该作品的建模对话，Agent 用本机 Blender 在工作区生成
 * preview.png / model.glb / scene.blend，回到这里保存版本后即可审稿回看。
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
  const last = work.versions.at(-1)
  const artifactKey = useMemo(() => work.versions.map(item => item.id).join(','), [work.versions])

  useEffect(() => {
    let alive = true
    setVersion(undefined)
    if (!last) return
    void catalog<Version>(directory, 'version', { workId: work.id, versionId: last.id })
      .then(value => { if (alive) setVersion(value) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [directory, work.id, last?.id, artifactKey])

  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await task() } catch (error) { onError(String(error).replace(/^Error: /, '')) } finally { setBusy(false) }
  }

  const preview = version?.preview
  const artifacts = version?.artifacts || []

  return <div className="blender-editor agent-editor">
    <div className="creative-ability">
      <span>{ready ? 'Agent 建模 · Blender 桥已就绪' : 'Agent 建模 · 需要桌面程序与运行中的引擎'}</span>
      <button disabled={busy || !ready || !prompt.trim()} onClick={() => { void run(() => onSend(prompt)) }}><Sparkles size={14} />交给 Agent 生成</button>
      <button disabled={busy} onClick={() => { void run(onReload) }}><RefreshCw size={14} />刷新产物</button>
    </div>
    <label className="agent-prompt">建模需求
      <textarea maxLength={4000} value={prompt} placeholder="例如：做一座低多边形浮空岛，一棵树、几块漂浮岩石，夜空冷色，出一张 1200px 预览和 GLB"
        onChange={event => onChange({ prompt: event.target.value })} />
    </label>
    <div className="agent-actions">
      <button disabled={busy} onClick={() => { void run(onCommit) }}><Save size={14} />记录版本</button>
      {native && <button disabled={busy} onClick={() => { void call('open_path', { path: `${directory}\\creative\\works\\${work.id}` }).catch(error => onError(String(error))) }}><FolderOpen size={14} />打开产物目录</button>}
      <span className="creative-note">产物：preview.png / model.glb / scene.blend · 每次记录版本会固化当前产物</span>
    </div>
    {preview
      ? <div className="blender-preview"><img src={`data:${preview.mime};base64,${preview.data}`} alt="Agent 建模预览，待人工审稿" /></div>
      : <div className="creative-empty"><Box size={42} /><h2>还没有可审稿的三维产物</h2><p>写下需求交给 Agent，生成完成后点「刷新产物」，再「记录版本」固化这一版。</p><small>Agent 使用本机 Blender 渲染，预览不会自动代替人工审稿</small></div>}
    <section className="creative-task-drawer">
      <header><strong>产物</strong><span>{version ? `版本 ${work.versions.length} · ${new Date(version.createdAt).toLocaleString('zh-CN')}` : '暂无已记录版本'}</span></header>
      <div className="creative-job-details">{artifacts.length
        ? artifacts.map(file => <span className="creative-artifact" key={file.name}>{file.name} · {Math.ceil(file.bytes / 1024)} KB</span>)
        : <span className="creative-note">尚未记录版本，或产物还没生成。</span>}</div>
    </section>
  </div>
}
