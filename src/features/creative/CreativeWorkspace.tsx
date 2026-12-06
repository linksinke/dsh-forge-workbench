import { useContext, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Box, Palette, Plus, Save, FolderOpen, Download, RefreshCw } from 'lucide-react'
import { EngineChat, EngineUiBlockedContext } from '@/features/chat/EngineChat'
import { ConversationExpandButton } from '@/components/ConversationExpandButton'
import { PaneDivider } from '@/features/mission/PaneDivider'
import { usePaneSize } from '@/features/mission/useBrainLayout'
import { paneExtent } from '@/features/mission/brain-layout'
import { useTracking } from '@/features/mission/WorkTracking'
import { programDirectory } from '@/features/mission/program-workspace'
import { call, native } from '@/lib/native'
import type { AppData, EngineStatus, Page } from '@/model'
import { DrawingEditor } from './DrawingEditor'
import { BlenderEditor } from './BlenderEditor'
import { AgentBlenderEditor } from './AgentBlenderEditor'
import { DesignPanel } from './DesignPanel'
import { useCreativeWork } from './useCreativeWork'
import { catalog, creativeMessage, designContext, downloadFile, isAgentWork, pngOf, workModeLabel, type CreativeKind, type Recipe, type Version } from './creative-service'
import { renderDrawing, type Drawing } from '../../../integrations/creative-mcp/drawing.mjs'
import './creative.css'

export function CreativeWorkspace({ data, kind, engine, onOpen, report }: { data: AppData; kind: CreativeKind; engine: EngineStatus; onOpen: (page: Page, id?: string) => void; report: (message: string) => void }) {
  const directory = programDirectory(data)
  return <CreativeWorkspaceBody key={`${directory}:${kind}`} data={data} kind={kind} directory={directory} engine={engine} onOpen={onOpen} report={report} />
}
function CreativeWorkspaceBody({ data, directory, kind, engine, onOpen, report }: { data: AppData; directory: string; kind: CreativeKind; engine: EngineStatus; onOpen: (page: Page, id?: string) => void; report: (message: string) => void }) {
  const model = useCreativeWork(directory, kind), { work } = model, tracking = useTracking()
  const [title, setTitle] = useState(''), [mode, setMode] = useState<Drawing['mode']>('canvas'), [tab, setTab] = useState<'works' | 'versions' | 'files' | 'design'>('works')
  const [blenderMode, setBlenderMode] = useState<'recipe' | 'agent'>('recipe')
  const [acting, setActing] = useState(false), [newOpen, setNewOpen] = useState(false), [version, setVersion] = useState<Version>()
  const side = useRef<HTMLElement>(null), root = useRef<HTMLDivElement>(null), size = usePaneSize(root), sideSize = usePaneSize(side)
  const preference = `forge-creative-layout:${directory}:${kind}`
  const [sideWidth, setSideWidth] = useState<number | null>(() => { try { return JSON.parse(localStorage.getItem(preference) || '{}').width || null } catch { return null } })
  const [topHeight, setTopHeight] = useState<number | null>(() => { try { return JSON.parse(localStorage.getItem(preference) || '{}').height || null } catch { return null } })
  const [resizing, setResizing] = useState(false), blocked = useContext(EngineUiBlockedContext)
  const width = paneExtent(sideWidth, size.width, 9, 300, 420, .36), height = paneExtent(topHeight, sideSize.height, 9, 150, 210, .43)
  const workId = useRef(''); workId.current = work?.id || ''
  useEffect(() => { localStorage.setItem(preference, JSON.stringify({ width: sideWidth, height: topHeight })) }, [sideWidth, topHeight, preference])
  useEffect(() => { setVersion(undefined) }, [work?.id])
  async function act(run: () => Promise<unknown>) {
    if (acting) return
    setActing(true); model.setError('')
    try { await run() } catch (error) { model.setError(creativeMessage(error)) }
    finally { setActing(false) }
  }
  async function commit() {
    if (work && localStorage.getItem(`forge-creative-design:${directory}:${work.id}`)) { setTab('design'); throw new Error('请先保存设计说明，再记录作品版本。') }
    const result = await model.mutate('commit')
    setTab('versions'); setVersion(undefined); report('作品版本已保存，仍待审稿')
    return result.versionId!
  }
  async function exportDrawing(format: 'svg' | 'png' | 'source') {
    if (!work || work.kind !== 'drawing') return
    const versionId = version?.id || await commit()
    const saved = await catalog<Version>(directory, 'version', { workId: work.id, versionId })
    const drawing = saved.source as Drawing, svg = renderDrawing(drawing)
    const blob = format === 'png' ? await pngOf(svg, drawing.width, drawing.height) : new Blob([format === 'svg' ? svg : drawing.mode === 'canvas' ? JSON.stringify(drawing, null, 2) : drawing.source], { type: format === 'svg' ? 'image/svg+xml' : 'text/plain;charset=utf-8' })
    if (native) {
      const png = format === 'png' ? await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(blob) }) : undefined
      const result = await model.mutate('export', { versionId, format, ...(png ? { png } : {}) }) as { revision: number; output?: string; file?: string }
      report(`已导出${result.file || '作品'}，保存于作品目录`)
    } else {
      const extension = format === 'source' ? drawing.mode === 'mermaid' ? 'mmd' : drawing.mode === 'svg' ? 'svg' : 'json' : format
      downloadFile(`${work.title}-${versionId}.${extension}`, blob); report('已按保存版本导出')
    }
  }
  async function connect() {
    if (!work) return
    const id = work.id
    await model.save()
    const created = await tracking.createSession(data.sceneId, directory, `creative-${id}`)
    if (workId.current === id) await model.mutate('session', { sessionId: created.sessionId })
  }
  async function bringToChat() {
    if (!work) return
    await model.save()
    const source = work.kind === 'drawing' ? work.draft as Drawing : undefined
    const detail = source ? source.mode === 'canvas' ? JSON.stringify(source) : source.source : JSON.stringify(work.draft)
    const context = `当前${kind === 'blender' ? '建模' : '绘图'}作品：${work.title}\n作品标识：${work.id}\n已保存草稿：creative/works/${work.id}/work.json\n请先讨论修改建议。当前内容${detail.length > 6000 ? '（仅节选，完整源稿见作品文件）' : ''}：\n${detail.slice(0, 6000)}`
    await call('engine_ui_insert_text', { scope: kind, text: `${context}\n\n${designContext(work.design)}` })
    report('创作上下文已带入对话草稿，请检查后发送')
  }
  /** Agent 建模：把需求连同产物目录一起交给该作品的建模对话。 */
  async function askAgent(prompt: string) {
    if (!work) return
    const id = work.id
    await model.save()
    if (!work.sessionId) {
      const created = await tracking.createSession(data.sceneId, directory, `creative-${id}`)
      await model.mutate('session', { sessionId: created.sessionId })
    }
    const folder = `${directory}\\creative\\works\\${id}`
    const context = [
      `【Agent 建模】作品：${work.title}`,
      `作品标识：${id}`,
      `产物目录：${folder}（只写这个目录，不写别处）`,
      '',
      '需求：',
      prompt.trim().slice(0, 4000),
      designContext(work.design),
      '',
      '用本机 Blender 完成这一版，产物放进上面的目录：preview.png（清晰预览，至少 800px）、model.glb、scene.blend。',
      `完成后调用 Blender 桥的 workbench_publish 工具（参数 work="${id}"），再简述这一版的改动，我在工作台里记录版本并审稿。`
    ].join('\n')
    await call('engine_ui_insert_text', { scope: kind, text: context })
    report('建模需求已带入对话，确认后发送，Agent 会在产物目录生成源稿与预览')
  }
  async function showVersion(id: string) { if (work) setVersion(await catalog<Version>(directory, 'version', { workId: work.id, versionId: id })) }
  const sourcePreview = version?.source && kind === 'drawing' ? renderDrawing(version.source as Drawing) : ''
  const workActions = work && <><button disabled={acting} onClick={() => { void act(async () => { await model.save(); report('草稿已保存') }) }}><Save size={15} />保存草稿</button><button disabled={acting} onClick={() => { void act(commit) }}>保存版本</button>{kind === 'drawing' && <button disabled={acting} onClick={() => { void act(() => exportDrawing('svg')) }}><Download size={15} />导出SVG</button>}</>
  return <EngineUiBlockedContext.Provider value={blocked || resizing || newOpen}>
    <div className="creative-workspace" ref={root} style={{ '--creative-side': `${width.value}px`, '--creative-top': `${height.value}px` } as CSSProperties}>
      {newOpen && <form className="creative-new" onSubmit={e => { e.preventDefault(); void act(async () => { await model.create(title || (kind === 'blender' ? '三维作品' : '绘图作品'), kind === 'blender' ? (blenderMode === 'agent' ? 'agent' : undefined) : mode); setTitle(''); setNewOpen(false) }) }}><label>作品名称<input autoFocus maxLength={120} value={title} onChange={e => setTitle(e.target.value)} placeholder={kind === 'blender' ? '例如：产品外壳初稿' : '例如：业务流程图'} /></label>{kind === 'drawing' && <label>创作方式<select value={mode} onChange={e => setMode(e.target.value as Drawing['mode'])}><option value="canvas">对象画布</option><option value="svg">SVG源稿</option><option value="mermaid">结构图（基础Mermaid）</option></select></label>}{kind === 'blender' && <label>建模方式<select value={blenderMode} onChange={e => setBlenderMode(e.target.value as 'recipe' | 'agent')}><option value="recipe">参数建模（长方体 / 椭圆柱）</option><option value="agent">Agent 建模（自由造型）</option></select></label>}<button disabled={acting || model.busy} type="submit">创建并打开</button><button type="button" onClick={() => setNewOpen(false)}>取消</button></form>}
      {model.error && <div className="creative-error" role="alert"><span>{model.error}</span><button onClick={() => { if (work) void act(() => model.select(work.id, true)); else void act(() => model.refresh()) }}>重新载入磁盘版本</button><button onClick={() => { const text = work && localStorage.getItem(`forge-creative-recovery:${directory}:${work.id}`); if (text) downloadFile(`${work?.title || '创作'}-恢复草稿.json`, new Blob([text], { type: 'application/json' })) }}>导出恢复草稿</button></div>}
      <div className="creative-body">
        <section className="creative-main" aria-label={kind === 'blender' ? '三维工作区' : '绘图工作区'}>
          {!work ? <div className="creative-empty">{kind === 'blender' ? <Box size={42} /> : <Palette size={42} />}<h2>{kind === 'blender' ? '把想法变成三维初稿' : '从一张可编辑画布开始'}</h2><p>{kind === 'blender' ? '参数建模适合快速出规整初稿；Agent 建模用本机 Blender 自由造型，出预览、GLB 与源稿。' : '画形状、写文字，或用结构描述完成一张图。'}</p><button className="button primary" onClick={() => setNewOpen(true)}>新建{kind === 'blender' ? '三维' : '绘图'}作品</button><small>{native ? '作品保存在程序工作区' : '浏览器作品保存在本机预览库，桌面作品独立管理'}</small></div> : <>
            <div className="creative-stage-header"><div><strong title={work.title}>{work.title}</strong><small>{workModeLabel(work.mode)} · {version ? '历史版本审稿' : '创作草稿'} · 已存 {work.versions.length} 个版本</small></div><button onClick={() => setTab('design')}>设计说明</button><button disabled={acting} onClick={() => { void act(commit) }}>记录版本</button></div>
            {version && <div className="creative-version-banner"><span title={version.design?.rationale}>查看已保存版本 · {version.createdAt} · 待审稿{version.design?.revisionNote && ` · ${version.design.revisionNote}`}</span><button onClick={() => setVersion(undefined)}>返回编辑草稿</button><button onClick={() => { void act(async () => { model.edit(structuredClone(version.source!)); setVersion(undefined) }) }}>作为新草稿</button></div>}
            {version?.artifacts?.length ? <div className="creative-version-files">{version.artifacts.map(file => <span title={file.path || file.name} className="creative-artifact" key={file.name}>{file.name} · {Math.ceil(file.bytes / 1024)} KB</span>)}{native && version.artifacts.some(file => file.path) && <button onClick={() => { void call('open_path', { path: `${directory}/creative/works/${work.id}/versions/${version.id}` }).catch(error => model.setError(creativeMessage(error))) }}>打开这一版源稿</button>}</div> : null}
            {version
              ? version.preview
                ? <div className="creative-version-preview"><img src={`data:${version.preview.mime};base64,${version.preview.data}`} alt="已保存版本预览，待人工审稿" /></div>
                : sourcePreview
                  ? <div className="creative-version-preview"><img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sourcePreview)}`} alt="已保存版本预览" /></div>
                  : <pre className="creative-version-source">{JSON.stringify(version.source, null, 2)}</pre>
              : kind === 'drawing'
                ? <DrawingEditor key={work.id} value={work.draft as Drawing} onChange={model.edit} />
                : isAgentWork(work)
                  ? <AgentBlenderEditor key={work.id} work={work} directory={directory} ready={native && engine.status === 'running'} onChange={model.edit} onSend={askAgent} onCommit={commit} onReload={() => model.select(work.id, true)} onError={model.setError} />
                  : <BlenderEditor key={work.id} work={work} sceneId={data.sceneId} onChange={model.edit} onPrepare={async (jobId: string, recipe: Recipe) => { await model.mutate('link', { jobId, recipe }) }} onSettings={() => onOpen('settings', 'plugins')} onError={model.setError} />}
          </>}
        </section>
        <PaneDivider label="调整创作画布与右栏宽度" orientation="vertical" value={width.value} min={width.min} max={width.max} direction={-1} onChange={setSideWidth} onActiveChange={setResizing} />
        <aside className="creative-side" ref={side}>
          <section className="creative-library"><header><div role="tablist" aria-label="创作资源">{(['works', 'versions', 'design', 'files'] as const).map(key => <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{({ works: '作品', versions: '版本', design: '设计', files: '文件' })[key]}</button>)}</div><div className="creative-library-actions"><button aria-label="新建作品" title="新建作品" disabled={model.busy || acting} onClick={() => setNewOpen(v => !v)}><Plus size={14} /></button><button aria-label="刷新作品列表" disabled={acting} onClick={() => { void act(() => model.refresh()) }}><RefreshCw size={14} /></button></div></header><div className="creative-library-scroll">
            {work && <div className="creative-work-actions" aria-label="当前作品操作"><strong title={work.title}>{work.title}</strong><span className={model.dirty ? 'creative-unsaved' : 'creative-saved'} role="status">{model.status}</span><div>{workActions}</div></div>}
            {tab === 'works' && <>{model.items.map(item => <button className={`creative-work-row ${work?.id === item.id ? 'selected' : ''}`} key={item.id} disabled={acting} onClick={() => { void act(() => model.select(item.id)) }}><span>{item.title}</span><small>{workModeLabel(item.mode)} · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small></button>)}{!model.items.length && <p className="creative-note">暂无作品，点击新建开始。</p>}{model.next && <button onClick={() => { void act(() => model.refresh(model.next!)) }}>继续加载作品</button>}</>}
            {tab === 'versions' && <>{work?.versions.slice().reverse().map((v, i) => <button className="creative-work-row" key={v.id} onClick={() => { void act(() => showVersion(v.id)) }}><span>版本 {work.versions.length - i} · 待审稿</span><small>{v.revisionNote || '未填写修改原因'}</small><small>{new Date(v.createdAt).toLocaleString('zh-CN')}</small></button>)}{!work?.versions.length && <p className="creative-note">保存版本后可在这里回看，草稿自动保存不会覆盖历史版本。</p>}</>}
            {tab === 'design' && work && <DesignPanel key={work.id} work={work} busy={acting} onSave={async design => { await model.mutate('save', { design }); report('设计说明已保存，下次记录版本将一并归档') }} />}
            {tab === 'files' && <div className="creative-file-actions"><p className="creative-note" title={directory}>当前目录：{directory}</p>{native && <button onClick={() => { void call('open_path', { path: directory }).catch(e => model.setError(creativeMessage(e))) }}><FolderOpen size={14} />打开工作目录</button>}{work && kind === 'drawing' && <><button disabled={acting} onClick={() => { void act(() => exportDrawing('source')) }}>导出可编辑源稿</button><button disabled={acting} onClick={() => { void act(() => exportDrawing('svg')) }}>导出SVG</button><button disabled={acting} onClick={() => { void act(() => exportDrawing('png')) }}>导出PNG</button><p className="creative-note">导出绑定已保存版本；未保存修改会先建立新版本。</p></>}{work && kind === 'blender' && <p className="creative-note">源稿、PNG和GLB在左侧实际作业的产物目录中查看。</p>}</div>}
          </div></section>
          <PaneDivider label="调整创作资源与对话高度" orientation="horizontal" value={height.value} min={height.min} max={height.max} onChange={setTopHeight} onActiveChange={setResizing} />
          <section className="creative-conversation"><header><div><strong>{kind === 'blender' ? '建模对话' : '绘图对话'}</strong><ConversationExpandButton region={side} /></div>{work && (work.sessionId ? <button disabled={!native || engine.status !== 'running' || acting} onClick={() => { void act(bringToChat) }}>带入对话</button> : <button disabled={!native || engine.status !== 'running' || acting} onClick={() => { void act(connect) }}>连接对话</button>)}</header><p className="creative-workspace-hint">对话可独立指定工作区；作品与历史版本仍保存在当前作品目录。</p><div className="creative-chat-body">{work?.sessionId ? <EngineChat engine={engine} sessionId={work.sessionId} scope={kind} /> : <p className="creative-note">{!work ? '选择作品后连接它的创作对话。' : !native ? '桌面程序中可连接官方创作对话与语音输入。' : '连接作品专属对话，继续讨论需求与修改意见。'}</p>}</div></section>
        </aside>
      </div>
    </div>
  </EngineUiBlockedContext.Provider>
}
