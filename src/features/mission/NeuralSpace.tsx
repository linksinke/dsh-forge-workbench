/** 指令台：真实工作关系 + Canvas 发光网络 + SVG 可访问交互。 */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { ArrowUpRight, Box, Focus, Layers2, Minus, Plus, X } from 'lucide-react'
import type { AppData, EngineStatus, Page } from '@/model'
import { sessionSummary, type SessionSnapshot } from '@/lib/statusbar-model'
import { CommandDetails } from './CommandTools'
import { activityLabel, buildNeuralGraph, categories, visibleNeuralGraph, type Kind, type NeuralNode, type NeuralSession } from './neural-graph'
import { clusterLayout, edgeCurve, nodeRadius, seedOf, topologyKey, type Point } from './neural-layout'
import { NeuralCanvas } from './NeuralCanvas'
import type { Neural3DApi, SpatialAnchor } from './NeuralSpace3D'
import { neuralAppearance } from './neural-appearance'
import { isNodeClick, nodeGesture, type NodeGesture } from './neural-gesture'
import { boundedPan, neuralScreenPoint, nodeDetailPosition, wheelZoomFactor, zoomNeuralAt, type NeuralViewport } from './neural-viewport'
import './neural.css'

const NeuralSpace3D = lazy(() => import('./NeuralSpace3D').then(module => ({ default: module.NeuralSpace3D })))

interface Props {
  data: AppData
  sessions: NeuralSession[]
  engine?: EngineStatus
  sessionSnapshot?: SessionSnapshot
  onOpen: (page: Page, entityId?: string) => void
  onSession: (id: string) => void
  compact?: boolean
  update?: (change: (data: AppData) => AppData) => void
  report?: (message: string) => void
  initialSelected?: string
  focusedNode?: string
  onSelectNode?: (kind: string, id: string) => void
}

export function NeuralSpace({ data, sessions, engine = { status: 'stopped' }, sessionSnapshot, onOpen, onSession, compact = false, update, report, initialSelected = '', focusedNode = '', onSelectNode }: Props) {
  const graph = useMemo(() => buildNeuralGraph(data, sessions, engine), [data, sessions, engine.status, engine.connected])
  const runtimeLive = engine.status === 'running' && engine.connected !== false && (!sessionSnapshot || !sessionSummary(sessions, sessionSnapshot, engine, Date.now()).stale)
  const [dimension, setDimension] = useState<'3d' | '2d'>('3d')
  const [spatialZoom, setSpatialZoom] = useState(1)
  const [spatialError, setSpatialError] = useState('')
  const spatialApi = useRef<Neural3DApi | null>(null)
  const spatialAnchor = useRef<SpatialAnchor | null>(null)
  const [kind, setKind] = useState<Kind | 'all'>('all')
  const [selected, setSelected] = useState('')
  const [hovered, setHovered] = useState('')
  const [viewport, setViewport] = useState<NeuralViewport>({ zoom: 1, pan: { x: 0, y: 0 } })
  const { zoom, pan } = viewport
  const viewRef = useRef(viewport)
  const pendingPositions = useRef<Record<string, Point> | null>(null)
  const interactionFrame = useRef(0)
  const [positions, setPositions] = useState<Record<string, Point>>({})
  const [size, setSize] = useState({ width: 1000, height: 700 })
  const [detailSize, setDetailSize] = useState({ width: 342, height: 260 })
  const container = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const detail = useRef<HTMLElement>(null)
  const dragging = useRef<{ node?: string; pointer: number; startX: number; startY: number; x: number; y: number; moved: boolean; gesture: NodeGesture } | null>(null)
  const lastNodeClick = useRef({ id: '', at: 0 })
  useEffect(() => {
    const cancel = () => { const pointer = dragging.current?.pointer; dragging.current = null; lastNodeClick.current = { id: '', at: 0 }; if (pointer !== undefined && svg.current?.hasPointerCapture(pointer)) svg.current.releasePointerCapture(pointer) }
    window.addEventListener('blur', cancel); window.addEventListener('resize', cancel); document.addEventListener('visibilitychange', cancel)
    return () => { cancel(); window.removeEventListener('blur', cancel); window.removeEventListener('resize', cancel); document.removeEventListener('visibilitychange', cancel) }
  }, [])
  const scheduleInteraction = () => {
    if (interactionFrame.current) return
    interactionFrame.current = requestAnimationFrame(() => {
      interactionFrame.current = 0
      setViewport(viewRef.current)
      const changes = pendingPositions.current
      pendingPositions.current = null
      if (changes) setPositions(previous => ({ ...previous, ...changes }))
    })
  }
  const changeView = (next: NeuralViewport) => { viewRef.current = next; scheduleInteraction() }
  useEffect(() => () => cancelAnimationFrame(interactionFrame.current), [])
  useEffect(() => {
    if (!initialSelected) return
    setSelected(`command:${initialSelected}`); setKind('all')
  }, [initialSelected])
  useEffect(() => {
    if (!focusedNode) return
    setSelected(focusedNode); setKind('all')
  }, [focusedNode])
  useEffect(() => {
    const element = container.current
    if (!element) return
    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    let measured = false
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const next = { width: Math.round(bounds.width), height: Math.round(bounds.height) }
      const commit = () => setSize(current => current.width === next.width && current.height === next.height ? current : next)
      clearTimeout(resizeTimer)
      // 连续调整窗宽时先由 SVG/Canvas 自然缩放，停下后再做一次昂贵的避让布局。
      if (!measured) { measured = true; commit() }
      else resizeTimer = setTimeout(commit, 100)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element); measure()
    return () => { observer.disconnect(); clearTimeout(resizeTimer) }
  }, [])
  useEffect(() => {
    cancelAnimationFrame(interactionFrame.current); interactionFrame.current = 0
    pendingPositions.current = null; dragging.current = null
    setPositions({})
    viewRef.current = { zoom: viewRef.current.zoom, pan: { x: 0, y: 0 } }
    setViewport(viewRef.current)
  }, [size.width, size.height, dimension])

  // React 的委托 wheel 可能为 passive；在 SVG 上注册才能可靠阻止外层滚动。
  useEffect(() => {
    const element = svg.current
    if (!element || dimension !== '2d') return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      if (dragging.current || !event.deltaY) return
      const matrix = element.getScreenCTM()?.inverse()
      if (!matrix) return
      const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix)
      changeView(zoomNeuralAt(viewRef.current, viewRef.current.zoom * wheelZoomFactor(event.deltaY, event.deltaMode, size.height), cursor, size.width, size.height))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [size.width, size.height, dimension])

  const { matching, visible, edges } = useMemo(() => visibleNeuralGraph(graph, kind, selected), [graph, kind, selected])
  const structure = topologyKey(visible, edges)
  const layout = useMemo(() => dimension === '2d' ? clusterLayout(visible, edges, size.width, size.height) : {}, [structure, size.width, size.height, dimension])
  const placed = useMemo(() => ({ ...layout, ...positions }), [layout, positions])
  const node = graph.nodes.find(item => item.id === selected)
  const command = node?.kind === 'command' ? data.graph.nodes.find(item => item.id === node.entityId) : undefined
  useLayoutEffect(() => {
    const element = detail.current
    if (!element || !node) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      const next = { width: Math.round(bounds.width), height: Math.round(bounds.height) }
      setDetailSize(current => current.width === next.width && current.height === next.height ? current : next)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element); measure()
    return () => observer.disconnect()
  }, [node, command])
  const detailPosition = useMemo(() => {
    if (dimension === '3d') return undefined
    const position = node && placed[node.id]
    if (!node || !position) return undefined
    const anchor = neuralScreenPoint(position, viewport, size.width, size.height)
    return nodeDetailPosition(anchor, detailSize, size, nodeRadius(node) * zoom + 18)
  }, [node, placed, viewport, size, detailSize, zoom, dimension])
  const anchorDetail = useCallback((anchor: SpatialAnchor) => {
    spatialAnchor.current = anchor
    if (!detail.current) return
    const at = nodeDetailPosition(anchor, detailSize, anchor, anchor.radius + 18)
    detail.current.style.left = `${at.x}px`; detail.current.style.top = `${at.y}px`
    detail.current.style.visibility = anchor.visible ? 'visible' : 'hidden'
  }, [detailSize])
  useLayoutEffect(() => {
    if (dimension === '3d' && spatialAnchor.current) anchorDetail(spatialAnchor.current)
    else if (detail.current) detail.current.style.visibility = 'visible'
  }, [dimension, detailSize, node?.id, anchorDetail])
  const highlight = hovered || selected
  const neighbors = useMemo(() => {
    const result = new Set(highlight ? [highlight] : [])
    for (const edge of edges) { if (edge.from === highlight) result.add(edge.to); if (edge.to === highlight) result.add(edge.from) }
    return result
  }, [edges, highlight])
  const selectNode = useCallback((id: string) => {
    setSelected(id)
    const item = graph.nodes.find(node => node.id === id)
    if (item) onSelectNode?.(item.kind, item.entityId)
  }, [graph, onSelectNode])
  const selectCommand = useCallback((id: string) => { setSelected(id ? `command:${id}` : ''); setKind('all') }, [])
  const open = useCallback((item: NeuralNode) => {
    if (item.kind === 'workspace') { onSelectNode?.('workspace','root'); return }
    if (item.kind === 'command' && !compact) selectCommand(item.entityId)
    else if (item.kind === 'session') onSession(item.entityId)
    else if (item.kind === 'scene') onOpen('settings', item.entityId)
    else if (item.page) onOpen(item.page, item.entityId)
  }, [compact, onSession, onOpen, selectCommand, onSelectNode])
  const point = (clientX: number, clientY: number) => {
    const matrix = svg.current?.getScreenCTM()?.inverse()
    return matrix ? new DOMPoint(clientX, clientY).matrixTransform(matrix) : { x: clientX, y: clientY }
  }
  const begin = useCallback((event: PointerEvent<SVGElement>, item?: NeuralNode) => {
    if (event.button !== 0 && event.button !== 1 || !event.isPrimary || dragging.current) return
    lastNodeClick.current = { id: '', at: 0 }
    event.preventDefault()
    event.stopPropagation()
    if (event.button === 1) item = undefined
    const start = point(event.clientX, event.clientY)
    const origin = item ? pendingPositions.current?.[item.id] || placed[item.id] : viewRef.current.pan
    dragging.current = { node: item?.id, pointer: event.pointerId, startX: start.x, startY: start.y, x: origin.x, y: origin.y, moved: false, gesture: nodeGesture(event, performance.now()) }
    svg.current?.setPointerCapture(event.pointerId)
  }, [placed])
  const workingCount = graph.nodes.filter(item => neuralAppearance(item, runtimeLive).glowing && item.kind !== 'workspace').length
  const failedCount = graph.nodes.filter(item => item.activity === 'failed').length

  const showAllLabels = visible.length <= 60 || zoom >= 1.7
  const objects = useMemo(() => dimension !== '2d' ? null : (<>
          {edges.map((edge, index) => {
            const a = placed[edge.from], b = placed[edge.to], c = edgeCurve(a, b, seedOf(`${edge.from}>${edge.to}`))
            return <path key={`${edge.from}-${edge.to}-${index}`} className="neural-edge-hit" d={`M${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`}><title>{edge.reason}</title></path>
          })}
          {visible.map((item, index) => {
            const p = placed[item.id], active = item.id === selected, near = !highlight || neighbors.has(item.id)
            const label = item.title.length > 16 ? `${item.title.slice(0, 15)}…` : item.title
            const labelWidth = Math.min(170, Math.max(52, [...label].reduce((width, c) => width + (c.charCodeAt(0) > 255 ? 10.5 : 6), 0) + 14))
            const showLabel = showAllLabels || item.kind === 'workspace' || item.kind === 'scene' || item.activity === 'failed' || (item.activity === 'working' && index < 21) || (highlight && neighbors.has(item.id))
            const labelY = nodeRadius(item) * 2.8 + 8
            const labelShiftX = Math.max(labelWidth / 2 + 6 - p.x, Math.min(0, size.width - p.x - labelWidth / 2 - 6))
            return <g key={item.id} transform={`translate(${p.x} ${p.y})`} className={`neural-node kind-${item.kind} ${active ? 'selected' : ''} ${item.activity}`} style={{ opacity: near ? 1 : .28 }} role="button" tabIndex={0}
              aria-label={`${categories.find(category => category.kind === item.kind)!.title} ${item.title}${activityLabel(item) ? `，${activityLabel(item)}` : ''}`}
              onPointerDown={event => begin(event, item)} onPointerEnter={() => { if (!dragging.current) setHovered(item.id) }} onPointerLeave={() => setHovered('')}
              onFocus={() => setHovered(item.id)} onBlur={() => setHovered('')}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectNode(item.id) } }} onDoubleClick={() => { if (lastNodeClick.current.id === item.id && performance.now() - lastNodeClick.current.at < 500) open(item) }}>
              <circle className="neural-hit-target" r={Math.max(19, nodeRadius(item) * 3)} />
              <circle className="neural-kernel" r={nodeRadius(item) * .35} fill={neuralAppearance(item, runtimeLive).color} />
              {showLabel && <g className="neural-node-label" transform={`translate(${labelShiftX} 0)`}><rect x={-labelWidth / 2} y={labelY} width={labelWidth} height={item.kind === 'workspace' ? 23 : 18} rx="6" /><text textAnchor="middle" y={labelY + (item.kind === 'workspace' ? 16 : 12.5)}>{label}</text>{item.activity !== 'idle' && item.kind !== 'workspace' && <text className={`neural-state-label ${item.activity}`} textAnchor="middle" y={labelY + 32}>{activityLabel(item)}</text>}</g>}
              <title>{item.title}{item.detail ? `\n${item.detail.slice(0, 150)}` : ''}</title>
            </g>
          })}
  </>), [edges, placed, visible, selected, highlight, neighbors, size.width, begin, selectNode, open, showAllLabels, dimension, runtimeLive])

  return (<section data-view={dimension} className={`neural-space ${compact ? 'compact' : ''} ${visible.length > 60 ? 'dense' : ''}`} aria-label="指令台">
    <div className="neural-canvas" ref={container}>
      {dimension === '3d' ? <Suspense fallback={<div className="neural-loading" role="status">正在打开三维空间</div>}><NeuralSpace3D nodes={visible} edges={edges} selected={selected} hovered={hovered} runtimeLive={runtimeLive} apiRef={spatialApi} onSelect={selectNode} onOpen={open} onHover={setHovered} onAnchor={anchorDetail} onZoom={setSpatialZoom} onUnavailable={message => { setSpatialError(message); setDimension('2d') }} /></Suspense> : <>
      <NeuralCanvas scene={{ nodes: visible, edges, positions: placed, width: size.width, height: size.height, zoom, pan, selected, hovered, runtimeLive }} />
      <svg ref={svg} viewBox={`0 0 ${size.width} ${size.height}`} role="group" aria-label="指令台关系与命令画布"
        onPointerDown={event => begin(event)} onPointerMove={event => {
          const current = dragging.current
          if (!current || current.pointer !== event.pointerId) return
          const cursor = point(event.clientX, event.clientY), dx = cursor.x - current.startX, dy = cursor.y - current.startY
          if (Math.abs(dx) + Math.abs(dy) > 3) current.moved = true
          if (current.node) {
            pendingPositions.current = { ...pendingPositions.current, [current.node]: { x: Math.max(24, Math.min(size.width - 24, current.x + dx / viewRef.current.zoom)), y: Math.max(24, Math.min(size.height - 24, current.y + dy / viewRef.current.zoom)) } }
            scheduleInteraction()
          } else changeView({ zoom: viewRef.current.zoom, pan: boundedPan({ x: current.x + dx, y: current.y + dy }, viewRef.current.zoom, size.width, size.height) })
        }} onPointerUp={event => {
          const current = dragging.current
          if (!current || current.pointer !== event.pointerId) return
          if (isNodeClick(current.gesture, event, current.moved, performance.now())) { lastNodeClick.current = { id: current.node || '', at: performance.now() }; selectNode(current.node || '') }
          dragging.current = null
          if (svg.current?.hasPointerCapture(event.pointerId)) svg.current.releasePointerCapture(event.pointerId)
        }} onPointerCancel={() => { dragging.current = null }} onLostPointerCapture={() => { dragging.current = null }} onAuxClick={event => { if (event.button === 1) event.preventDefault() }}>
        <g transform={`translate(${size.width / 2 + pan.x} ${size.height / 2 + pan.y}) scale(${zoom}) translate(${-size.width / 2} ${-size.height / 2})`}>
          {objects}
        </g>
      </svg></>}
      <div className="neural-space-mode"><button title={dimension === '3d' ? '切换二维备用视图' : '切换三维空间视图'} aria-label={dimension === '3d' ? '切换二维备用视图' : '切换三维空间视图'} onClick={() => { setSpatialError(''); setDimension(value => value === '3d' ? '2d' : '3d') }}>{dimension === '3d' ? <Box size={13} /> : <Layers2 size={13} />}<span>{dimension === '3d' ? '3D' : '2D'}</span></button><div className="neural-summary">{visible.length} 节点 · {edges.length} 关系{workingCount ? ` · ${workingCount} 点亮` : ''}{failedCount ? ` · ${failedCount} 异常` : ''}</div>{spatialError && <span role="status">{spatialError}</span>}</div>
      <div className="neural-controls">
        <button aria-label="缩小关系图" title="缩小（滚轮也可缩放）" onClick={() => dimension === '3d' ? spatialApi.current?.zoomBy(1 / 1.15) : changeView(zoomNeuralAt(viewRef.current, viewRef.current.zoom - .15, { x: size.width / 2, y: size.height / 2 }, size.width, size.height))}><Minus size={15} /></button><span title={dimension === '3d' ? '拖动旋转 · 右键或Shift拖动平移 · 滚轮缩放 · 拖动节点移动' : '滚轮缩放 · 拖动空白平移 · 拖动节点调整位置'}>{Math.round((dimension === '3d' ? spatialZoom : zoom) * 100)}%</span>
        <button aria-label="放大关系图" title="放大（滚轮也可缩放）" onClick={() => dimension === '3d' ? spatialApi.current?.zoomBy(1.15) : changeView(zoomNeuralAt(viewRef.current, viewRef.current.zoom + .15, { x: size.width / 2, y: size.height / 2 }, size.width, size.height))}><Plus size={15} /></button>
        <button aria-label="重置关系图视角" title="重置视角" onClick={() => { if (dimension === '3d') spatialApi.current?.reset(); else { pendingPositions.current = null; dragging.current = null; changeView({ zoom: 1, pan: { x: 0, y: 0 } }); setPositions({}) } }}><Focus size={15} /></button>
      </div>
      {matching.length > visible.length && <div className="neural-overflow">显示 {visible.length} / {matching.length} 个对象，可通过底部图例筛选</div>}
        {node && (
          <aside ref={detail} className={`neural-detail ${command ? 'command-detail' : ''}`} style={detailPosition ? { left: detailPosition.x, top: detailPosition.y } : undefined}>
            <header>
              <span style={{ color: node.color }}>
                {categories.find((category) => category.kind === node.kind)!.title}
                {activityLabel(node) ? ` · ${activityLabel(node)}` : ''}
              </span>
              <button aria-label="关闭节点详情" onClick={() => setSelected('')}>
                <X size={14} />
              </button>
            </header>
            <h2>{node.title}</h2>
            <p>{node.detail || '已记录的工作内容'}</p>
            {command && update && report && !compact ? <CommandDetails key={command.id} data={data} update={update} report={report} onSelect={selectCommand} command={command} /> : <button className="neural-open" onClick={() => open(node)}>
              打开内容
              <ArrowUpRight size={14} />
            </button>}
          </aside>
        )}
      </div>

      <footer className="neural-footer">
        <div>
          {categories
            .filter((category) => category.kind !== 'workspace' && graph.nodes.some((item) => item.kind === category.kind))
            .map((category) => (
              <button
                key={category.kind}
                onClick={() =>
                  setKind((value) => (value === category.kind ? 'all' : category.kind))
                }
                className={kind === category.kind ? 'active' : ''}
              >
                <i style={{ background: category.color }} />
                {category.title}
              </button>
            ))}
        </div>
      </footer>
    </section>
  )
}
