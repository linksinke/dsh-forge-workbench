import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import { renderDrawing, type Drawing, type DrawObject } from '../../../integrations/creative-mcp/drawing.mjs'

interface Props { value: Drawing; onChange: (drawing: Drawing) => void }
export function DrawingEditor({ value, onChange }: Props) {
  const [selected, setSelected] = useState(''), [zoom, setZoom] = useState(1), [source, setSource] = useState(false)
  const [undo, setUndo] = useState<Drawing[]>([]), [redo, setRedo] = useState<Drawing[]>([])
  const [dragging, setDragging] = useState<DrawObject>(), drag = useRef<{ id: string; x: number; y: number; start: DrawObject; last?: DrawObject } | undefined>(undefined)
  const svg = useRef<SVGSVGElement>(null), lastPreview = useRef('')
  const stage = useRef<HTMLDivElement>(null), arrowId = `canvas-arrow-${useId().replace(/:/g, '')}`
  const fit = () => {
    const bounds = stage.current
    if (bounds) setZoom(Math.max(.1, Math.min(3, Math.min((bounds.clientWidth - 64) / value.width, (bounds.clientHeight - 64) / value.height))))
  }
  const render = useMemo(() => { try { const result = renderDrawing(value); lastPreview.current = result; return { svg: result, error: '' } } catch (error) { return { svg: lastPreview.current, error: String(error).replace('Error: ', '') } } }, [value])
  const object = value.objects.find(o => o.id === selected)
  const change = (next: Drawing) => { setUndo(items => { const history = [...items.slice(-79), structuredClone(value)]; let bytes = JSON.stringify(history).length; while (bytes > 4 * 1024 * 1024 && history.length > 1) bytes -= JSON.stringify(history.shift()).length; return history }); setRedo([]); onChange(next) }
  const update = (patch: Partial<DrawObject>) => { if (object) change({ ...value, objects: value.objects.map(o => o.id === selected ? { ...o, ...patch } : o) }) }
  useEffect(() => { if (object && !value.objects.some(o => o.id === object.id)) setSelected('') }, [value.objects])
  const add = (type: DrawObject['type']) => {
    if (value.objects.length >= 500) return
    const next: DrawObject = { id: crypto.randomUUID(), type, x: Math.min(80 + value.objects.length * 16 % 300, value.width - 40), y: Math.min(80 + value.objects.length * 16 % 180, value.height - 40), width: Math.min(200, value.width / 2), height: Math.min(type === 'line' || type === 'arrow' ? 2 : 110, value.height / 2), fill: type === 'text' ? '#1e293b' : '#36a9c9', stroke: '#334155', text: type === 'text' ? '双击后在属性中编辑文字' : '', fontSize: 28 }
    change({ ...value, objects: [...value.objects, next] }); setSelected(next.id)
  }
  const point = (event: PointerEvent) => { const matrix = svg.current?.getScreenCTM(); if (!matrix) return { x: 0, y: 0 }; return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) }
  const start = (event: PointerEvent<SVGElement>, item: DrawObject) => { if (event.button !== 0) return; event.preventDefault(); event.stopPropagation(); setSelected(item.id); const p = point(event); drag.current = { id: item.id, x: p.x, y: p.y, start: item }; event.currentTarget.setPointerCapture(event.pointerId) }
  const move = (event: PointerEvent<SVGElement>) => { const d = drag.current; if (!d) return; const p = point(event); d.last = { ...d.start, x: Math.max(0, Math.min(value.width - d.start.width, d.start.x + p.x - d.x)), y: Math.max(0, Math.min(value.height - d.start.height, d.start.y + p.y - d.y)) }; setDragging(d.last) }
  const finish = () => { const d = drag.current; drag.current = undefined; if (d?.last) change({ ...value, objects: value.objects.map(o => o.id === d.id ? d.last! : o) }); setDragging(undefined) }
  const fields = <div className="drawing-object-fields">
    <label>宽度<input type="number" min="64" max="4096" value={value.width} onChange={e => { const n = Number(e.target.value); if (n >= 64 && n <= 4096 && value.objects.every(o => o.x + o.width <= n)) change({ ...value, width: n }) }} /></label>
    <label>高度<input type="number" min="64" max="4096" value={value.height} onChange={e => { const n = Number(e.target.value); if (n >= 64 && n <= 4096 && value.objects.every(o => o.y + o.height <= n)) change({ ...value, height: n }) }} /></label>
    <label>背景<input type="color" value={value.background === 'none' ? '#ffffff' : value.background} onChange={e => change({ ...value, background: e.target.value })} /></label>
    <label><input type="checkbox" checked={value.background === 'none'} onChange={e => change({ ...value, background: e.target.checked ? 'none' : '#ffffff' })} />透明</label>
    {object && <><span className="creative-field-separator">选中对象</span>{(['x', 'y', 'width', 'height', 'fontSize'] as const).map(key => <label key={key}>{({ x: '横坐标', y: '纵坐标', width: '对象宽', height: '对象高', fontSize: '字号' })[key]}<input type="number" value={object[key]} min={key === 'x' || key === 'y' ? 0 : key === 'fontSize' ? 8 : 1} max={key === 'fontSize' ? 160 : key === 'x' || key === 'width' ? value.width : value.height} onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= (key === 'x' || key === 'y' ? 0 : key === 'fontSize' ? 8 : 1) && n <= (key === 'fontSize' ? 160 : key === 'x' || key === 'width' ? value.width : value.height)) update({ [key]: n }) }} /></label>)}
      <label>填充<input type="color" value={object.fill === 'none' ? '#ffffff' : object.fill} onChange={e => update({ fill: e.target.value })} /></label><label>线条<input type="color" value={object.stroke === 'none' ? '#334155' : object.stroke} onChange={e => update({ stroke: e.target.value })} /></label>
      {object.type === 'text' && <label className="creative-text-field">文字<textarea maxLength={10000} value={object.text} onChange={e => update({ text: e.target.value })} /></label>}
      <button onClick={() => change({ ...value, objects: [...value.objects.filter(o => o.id !== selected), object] })}>置顶</button><button onClick={() => change({ ...value, objects: [object, ...value.objects.filter(o => o.id !== selected)] })}>置底</button>
      <button onClick={() => update({ x: (value.width - object.width) / 2 })}>水平居中</button><button onClick={() => update({ y: (value.height - object.height) / 2 })}>垂直居中</button><button onClick={() => { change({ ...value, objects: value.objects.filter(o => o.id !== selected) }); setSelected('') }}>删除对象</button></>}
  </div>
  return <div className="drawing-editor">
    <div className="drawing-toolbar">
      {value.mode === 'canvas' && <>{(['rect', 'ellipse', 'text', 'line', 'arrow'] as const).map(type => <button key={type} onClick={() => add(type)}>{({ rect: '矩形', ellipse: '椭圆', text: '文字', line: '直线', arrow: '箭头' })[type]}</button>)}<button disabled={!undo.length} onClick={() => { setRedo(r => [...r, value]); onChange(undo.at(-1)!); setUndo(u => u.slice(0, -1)) }}>撤销</button><button disabled={!redo.length} onClick={() => { setUndo(u => [...u, value]); onChange(redo.at(-1)!); setRedo(r => r.slice(0, -1)) }}>重做</button><button onClick={() => setSource(v => !v)}>{source ? '返回画布' : '查看对象源稿'}</button></>}
      <button onClick={() => setZoom(z => Math.max(.1, z - .25))}>缩小</button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(z => Math.min(3, z + .25))}>放大</button><button onClick={fit}>适应</button><button onClick={() => setZoom(1)}>100%</button>
    </div>
    <details className="drawing-properties" open={Boolean(object)}><summary>{object ? '选中对象 · 属性与图层' : '画布设置与对象属性'}</summary>{fields}</details>
    {render.error && <p className="creative-error" role="alert">{render.error}。下方保留上次成功预览。</p>}
    <div className={`drawing-edit-area ${value.mode !== 'canvas' || source ? 'with-source' : ''}`}>
      {(value.mode !== 'canvas' || source) && <label className="drawing-source"><span>{value.mode === 'canvas' ? '对象源稿（只读）' : value.mode === 'mermaid' ? '结构图源稿 · 基础 flowchart 子集' : 'SVG源稿 · 安全矢量标签'}</span><textarea spellCheck={false} aria-label="绘图源稿" readOnly={value.mode === 'canvas'} value={value.mode === 'canvas' ? JSON.stringify(value, null, 2) : value.source} onChange={e => change({ ...value, source: e.target.value })} /></label>}
      <div className="drawing-canvas-scroll" ref={stage}>
        <div className="drawing-stage-caption">{value.width} × {value.height} · {value.mode === 'canvas' ? `${value.objects.length} 个对象 · 拖动调整，右侧保存版本` : '源稿实时预览'}</div>
        {value.mode === 'canvas' ? <svg ref={svg} aria-label="可编辑绘图画布" tabIndex={0} viewBox={`0 0 ${value.width} ${value.height}`} style={{ width: value.width * zoom, height: value.height * zoom, background: value.background === 'none' ? undefined : value.background }} onPointerDown={() => setSelected('')} onKeyDown={e => { if ((e.key === 'Delete' || e.key === 'Backspace') && object) { e.preventDefault(); change({ ...value, objects: value.objects.filter(o => o.id !== object.id) }); setSelected('') } }}>
          <defs><marker id={arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#334155" /></marker></defs>
          {value.objects.map(original => { const o = dragging?.id === original.id ? dragging : original; return <g key={o.id} onPointerDown={e => start(e, original)} onPointerMove={move} onPointerUp={finish} onPointerCancel={() => { drag.current = undefined; setDragging(undefined) }} onDoubleClick={() => setSelected(o.id)} className="drawing-object">
            {o.type === 'rect' ? <rect x={o.x} y={o.y} width={o.width} height={o.height} rx={8} fill={o.fill} stroke={o.stroke} strokeWidth={2} /> : o.type === 'ellipse' ? <ellipse cx={o.x + o.width / 2} cy={o.y + o.height / 2} rx={o.width / 2} ry={o.height / 2} fill={o.fill} stroke={o.stroke} strokeWidth={2} /> : o.type === 'text' ? <text x={o.x} y={o.y + o.fontSize} fill={o.fill} fontSize={o.fontSize} fontFamily="sans-serif">{o.text.split('\n').map((t, i) => <tspan key={i} x={o.x} dy={i ? o.fontSize * 1.3 : 0}>{t}</tspan>)}</text> : <><line x1={o.x} y1={o.y} x2={o.x + o.width} y2={o.y + o.height} stroke={o.stroke} strokeWidth={3} markerEnd={o.type === 'arrow' ? `url(#${arrowId})` : undefined} /><line x1={o.x} y1={o.y} x2={o.x + o.width} y2={o.y + o.height} stroke="transparent" strokeWidth={16} /></>}
            {selected === o.id && <rect x={o.x - 4} y={o.y - 4} width={o.width + 8} height={o.height + 8} fill="none" stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" pointerEvents="none" />}
          </g> })}
        </svg> : render.svg && <img style={{ width: value.width * zoom, height: value.height * zoom }} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(render.svg)}`} alt="绘图预览" />}
      </div>
    </div>
  </div>
}
