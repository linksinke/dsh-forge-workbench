import { useRef, useState } from 'react'
import { emptyDrawing, renderDrawing, validateDrawing, type Drawing } from '../../../integrations/creative-mcp/drawing.mjs'
import { DrawingEditor } from '../creative/DrawingEditor'
import { documentOutline, appendDocumentVersion, prepareDocumentVersion, restoredDocumentDraft, verifyDocumentVersion, versionContent, workshopOf, type DocumentVersion, type DocumentWorkshop, type WorkshopDocument } from './document-workshop-model'
import '../creative/creative.css'

export function DocumentRationale({ document, edit }: { document: WorkshopDocument; edit: (patch: Partial<WorkshopDocument>) => void }) {
  const workshop = workshopOf(document)
  return <details className="document-rationale"><summary>设计与修改理念 <span>{workshop.versions.length ? `已存 ${workshop.versions.length} 个版本` : '保留每次改稿的判断依据'}</span></summary><div className="document-rationale-fields">
    {([{ key: 'rationale', label: '设计理念', placeholder: '目标读者、表达取舍、图形与文档的设计依据' }, { key: 'changeNote', label: '本次修改', placeholder: '改了什么、为什么修改' }, { key: 'feedback', label: '审稿与反馈', placeholder: '读者反馈、待解决的问题' }, { key: 'nextStep', label: '下一步', placeholder: '下一轮改进方向与验收标准' }, { key: 'sourceReferences', label: '学习与来源', placeholder: '参考文档、设计师或案例链接，以及值得借鉴的方法' }] as const).map(field => <label key={field.key}>{field.label}<textarea maxLength={20000} rows={2} placeholder={field.placeholder} value={workshop[field.key]} onChange={event => edit({ workshop: { ...workshop, [field.key]: event.target.value } })} /></label>)}
  </div></details>
}

export function DocumentProcessing({ document, edit, focusLine }: { document: WorkshopDocument; edit: (patch: Partial<WorkshopDocument>) => void; focusLine: (line: number) => void }) {
  const outline = documentOutline(document.body)
  const append = (text: string) => edit({ body: document.body + (document.body ? '\n\n' : '') + text })
  return <details className="document-processing"><summary>文档处理 <span>{outline.length} 个章节 · {document.body.trim().split(/\s+/).filter(Boolean).length} 个词段</span></summary><div className="document-processing-tools">
    <button onClick={() => append('# 背景与目标\n\n## 现状与问题\n\n## 方案与图解\n\n## 实施与验收\n\n## 参考资料\n')}>追加方案骨架</button><button onClick={() => append('# 摘要\n\n## 关键发现\n\n## 证据与分析\n\n## 结论与建议\n\n## 来源与局限\n')}>追加报告骨架</button><button onClick={() => append('| 项目 | 内容 | 状态 |\n| --- | --- | --- |\n|  |  |  |')}>插入表格</button><button disabled={!outline.length} onClick={() => append('## 文档大纲\n\n' + outline.map(item => '  '.repeat(item.level - 1) + '- ' + item.title).join('\n'))}>追加大纲</button>
  </div><nav aria-label="文档章节" className="document-outline">{outline.length ? outline.map(item => <button key={item.line} style={{ paddingInlineStart: 8 + (item.level - 1) * 12 }} onClick={() => focusLine(item.line)}>{item.title}<small>第 {item.line} 行</small></button>) : <span>使用 # 标题组织文档后，可从这里定位章节。</span>}</nav></details>
}

export function DocumentGraphics({ document, edit, exportGraphic }: { document: WorkshopDocument; edit: (patch: Partial<WorkshopDocument>) => void; exportGraphic: (svg: string) => Promise<void> }) {
  const workshop = workshopOf(document)
  const [error, setError] = useState('')
  const change = (drawing: Drawing) => { try { validateDrawing(drawing); edit({ workshop: { ...workshop, drawing } }); setError('') } catch (reason) { setError(String(reason)) } }
  const exportSvg = async () => { try { setError(''); await exportGraphic(renderDrawing(workshop.drawing)) } catch (reason) { setError(String(reason)) } }
  const insertSource = () => {
    try {
      const svg = renderDrawing(workshop.drawing)
      // A longer fence protects source strings containing backticks.
      const fence = '`'.repeat(Math.max(3, ...Array.from(svg.matchAll(/`+/g), match => match[0].length + 1)))
      edit({ body: document.body + '\n\n' + fence + 'svg\n' + svg + '\n' + fence + '\n' })
      setError('图稿源文已追加到正文，可在预览中查看图形。')
    } catch (reason) { setError(String(reason)) }
  }
  return <div className="document-graphics"><div className="document-graphics-actions"><div role="group" aria-label="图稿类型">{(['canvas', 'svg', 'mermaid'] as const).map(mode => <button key={mode} aria-pressed={workshop.drawing.mode === mode} onClick={() => change({ ...workshop.drawing, mode, source: workshop.drawing.source || emptyDrawing(mode).source })}>{({ canvas: '自由画布', svg: 'SVG 图稿', mermaid: '流程图' })[mode]}</button>)}</div><button onClick={insertSource}>图稿插入正文</button><button onClick={() => { void exportSvg() }}>导出 SVG</button></div>{error && <p className="document-workshop-status" role="status">{error}</p>}<DrawingEditor key={document.id} value={workshop.drawing} onChange={change} /></div>
}

export function DocumentVersions({ document, current, commit, report, exportArchive }: { document: WorkshopDocument; current: () => WorkshopDocument | undefined; commit: (change: (value: WorkshopDocument) => WorkshopDocument) => Promise<void>; report: (text: string) => void; exportArchive: (archive: string) => Promise<void> }) {
  const workshop = workshopOf(document)
  const [selected, setSelected] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<DocumentVersion>()
  const lock = useRef(false)
  const run = async (task: () => Promise<void>) => { if (lock.current) return; lock.current = true; setBusy(true); try { await task() } catch (error) { report(String(error)) } finally { lock.current = false; setBusy(false) } }
  const save = () => run(async () => {
    const snapshot = await prepareDocumentVersion(document, crypto.randomUUID(), new Date().toISOString())
    const expectedHead = workshop.versions.at(-1)?.id
    let added = false
    await commit(value => { const next = appendDocumentVersion(value, snapshot, expectedHead); added = next !== value; return next })
    report(added ? `已保存 v${snapshot.version}，后续编辑仍保留在当前草稿` : '内容与最近版本一致，未重复创建')
  })
  const restore = (version: number) => run(async () => {
    const captured = current()
    if (!captured) throw new Error('文档已移除')
    const contentBefore = JSON.stringify(versionContent(captured))
    const checkpoint = await prepareDocumentVersion(captured, crypto.randomUUID(), new Date().toISOString())
    const draft = await restoredDocumentDraft(captured, version)
    await commit(latest => {
      if (JSON.stringify(versionContent(latest)) !== contentBefore || workshopOf(latest).versions.at(-1)?.id !== workshopOf(captured).versions.at(-1)?.id) throw new Error('恢复期间草稿发生变化，已保留新编辑，请重试')
      const preserved = appendDocumentVersion(latest, checkpoint, workshopOf(captured).versions.at(-1)?.id)
      return { ...latest, title: draft.title, body: draft.body, workshop: { ...draft.workshop!, versions: workshopOf(preserved).versions }, updatedAt: new Date().toISOString() }
    })
    report(`v${version} 已恢复为草稿，恢复前内容已保留版本；可继续改稿后保存新版本`)
  })
  const inspect = (version: DocumentVersion) => run(async () => { await verifyDocumentVersion(version); setSelected(version.version); setPreview(version) })
  return <div className="document-versions"><header><div><strong>版本演进</strong><p>正文、图稿与修改理念一起留存；恢复后继续形成新版本。</p></div><button disabled={busy} onClick={() => { void save() }}>保存新版本</button><button disabled={busy || !workshop.versions.length} onClick={() => { void run(() => exportArchive(JSON.stringify({ schemaVersion: 1, documentId: document.id, versions: workshop.versions }, null, 2))) }}>导出版本档案</button></header><div className="document-version-body"><aside aria-label="版本列表">{[...workshop.versions].reverse().map(version => <button key={version.id} aria-pressed={version.version === selected} onClick={() => { void inspect(version) }}><strong>v{version.version} · {version.title}</strong><span>{version.changeNote || '保存图文快照'}</span><small>{new Date(version.createdAt).toLocaleString()} {version.parentVersion ? `· 源自 v${version.parentVersion}` : ''}</small></button>)}{!workshop.versions.length && <p>还没有版本。先编辑正文或图稿，再保存第一个版本。</p>}</aside>{preview ? <section aria-label="版本内容"><div className="document-version-heading"><strong>v{preview.version} 只读快照</strong><button disabled={busy} onClick={() => { void restore(preview.version) }}>恢复为新草稿</button></div><p className="document-version-hash" title={preview.sha256}>SHA-256 {preview.sha256}</p><dl>{(['rationale', 'changeNote', 'feedback', 'nextStep', 'sourceReferences'] as const).map(key => <div key={key}><dt>{({ rationale: '设计理念', changeNote: '本次修改', feedback: '反馈', nextStep: '下一步', sourceReferences: '学习与来源' })[key]}</dt><dd>{preview[key] || '—'}</dd></div>)}</dl><pre>{preview.body || '空正文'}</pre><VersionDrawing drawing={preview.drawing} /></section> : <div className="document-version-empty">选择一个版本查看内容、理念和图稿</div>}</div></div>
}

function VersionDrawing({ drawing }: { drawing: DocumentWorkshop['drawing'] }) {
  try { return <img className="document-version-figure" alt="历史版本图稿" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderDrawing(drawing))} /> } catch { return <p>图稿无法预览，源稿仍保留在版本档案。</p> }
}

export function DocumentCode({ className, children }: { className?: string; children?: React.ReactNode }) {
  if (className === 'language-svg') {
    try { const svg = renderDrawing({ ...emptyDrawing('svg'), source: String(children).trim() }); return <span className="document-inline-figure"><img alt="文档图稿" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)} /><details><summary>图稿源文</summary><code className={className}>{children}</code></details></span> } catch { /* Invalid or unsafe source remains visible as text. */ }
  }
  return <code className={className}>{children}</code>
}
