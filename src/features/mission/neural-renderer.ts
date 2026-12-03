import { paintNeuralFrame, type NeuralScene } from './neural-paint.ts'
import { curvePoint, edgeCurve, nodeRadius, seedOf } from './neural-layout.ts'
import { neuralAppearance } from './neural-appearance.ts'

interface Surface { canvas: CanvasImageSource; context: CanvasRenderingContext2D }
type SurfaceFactory = (width: number, height: number) => Surface | null
const surface: SurfaceFactory = (width, height) => {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width); canvas.height = Math.ceil(height)
  const context = canvas.getContext('2d')
  return context ? { canvas, context } : null
}

/** 密集图的静态层按数据缓存；平移缩放仅变换位图，运行环/传播保持真实活动语义。 */
export function createNeuralPainter(makeSurface: SurfaceFactory = surface) {
  let backdrop: Surface | null = null, graph: Surface | null = null
  let previous: NeuralScene | undefined, theme = false, graphScale = 1
  const padding = 100
  return (ctx: CanvasRenderingContext2D, scene: NeuralScene, seconds: number, light: boolean, reduced: boolean) => {
    if (scene.nodes.length <= 60) { paintNeuralFrame(ctx, scene, seconds, light, reduced); return }
    const dimensionsChanged = !previous || previous.width !== scene.width || previous.height !== scene.height
    const backgroundChanged = dimensionsChanged || theme !== light
    const graphWidth = scene.width + padding * 2, graphHeight = scene.height + padding * 2
    // 随缩放提升缓存分辨率，最多约 1200 万像素；不因缩小反复释放/重建。
    const maxQuality = Math.min(2.5, Math.sqrt(12_000_000 / (graphWidth * graphHeight)))
    const quality = Math.min(maxQuality, Math.max(1, Math.ceil(scene.zoom * (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1) * 2) / 2))
    const graphChanged = backgroundChanged || quality > graphScale || !previous || previous.nodes !== scene.nodes || previous.edges !== scene.edges || previous.positions !== scene.positions || previous.selected !== scene.selected || previous.hovered !== scene.hovered || previous.runtimeLive !== scene.runtimeLive
    if (backgroundChanged) {
      if (!backdrop || dimensionsChanged) backdrop = makeSurface(scene.width, scene.height)
      if (backdrop) paintNeuralFrame(backdrop.context, { ...scene, nodes: [], edges: [], zoom: 1, pan: { x: 0, y: 0 } }, 0, light, true)
    }
    if (graphChanged) {
      const nextScale = dimensionsChanged ? quality : Math.max(quality, Math.min(maxQuality, graphScale))
      // 悬浮、主题、拖节点只重新绘制；避免每帧丢弃并分配数十 MB 的位图。
      if (!graph || dimensionsChanged || nextScale !== graphScale) graph = makeSurface(graphWidth * nextScale, graphHeight * nextScale)
      graphScale = nextScale
      if (graph) {
        graph.context.setTransform(1, 0, 0, 1, 0, 0)
        graph.context.clearRect(0, 0, Math.ceil(graphWidth * graphScale), Math.ceil(graphHeight * graphScale))
        graph.context.scale(graphScale, graphScale)
        graph.context.translate(padding, padding)
        paintNeuralFrame(graph.context, { ...scene, zoom: 1, pan: { x: 0, y: 0 } }, 0, light, true, { background: false, activeRings: false })
      }
    }
    previous = scene; theme = light
    if (!backdrop || !graph) { paintNeuralFrame(ctx, scene, seconds, light, reduced); return }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'
    ctx.drawImage(backdrop.canvas, 0, 0)
    ctx.save()
    ctx.translate(scene.width / 2 + scene.pan.x, scene.height / 2 + scene.pan.y)
    ctx.scale(scene.zoom, scene.zoom)
    ctx.translate(-scene.width / 2, -scene.height / 2)
    ctx.drawImage(graph.canvas, -padding, -padding, graphWidth, graphHeight)
    const focus = scene.hovered || scene.selected
    const nodes = new Map(scene.nodes.map(node => [node.id, node]))
    const neighbors = new Set(focus ? [focus] : [])
    if (focus) for (const edge of scene.edges) {
      if (edge.from === focus) neighbors.add(edge.to)
      if (edge.to === focus) neighbors.add(edge.from)
    }
    // 大图最多 16 条传播粒子、16 个旋转环；所有执行节点仍有静态光晕与 SVG 状态。
    const animated = [...scene.nodes].sort((a, b) => Number(b.id === focus) - Number(a.id === focus))
      .filter(node => neuralAppearance(node, scene.runtimeLive).glowing).slice(0, 16)
    for (const node of animated) {
      const point = scene.positions[node.id]
      if (!point) continue
      ctx.globalAlpha = !focus || neighbors.has(node.id) ? .92 : .22
      const angle = reduced ? -.7 : seconds * (node.activity === 'failed' ? -.7 : .55) + seedOf(node.id) % 6
      ctx.strokeStyle = node.color; ctx.lineWidth = 1.2
      ctx.beginPath(); ctx.arc(point.x, point.y, nodeRadius(node) * 3.4 + 4, angle, angle + Math.PI * 1.35); ctx.stroke()
    }
    if (!reduced) {
      let pulses = 0
      for (const edge of scene.edges) {
        const from = nodes.get(edge.from), to = nodes.get(edge.to)
        if (!from || !to || !neuralAppearance(from, scene.runtimeLive).glowing || !neuralAppearance(to, scene.runtimeLive).glowing) continue
        if (focus && !neighbors.has(edge.from) && !neighbors.has(edge.to)) continue
        if (pulses++ >= 16) break
        const a = scene.positions[edge.from], b = scene.positions[edge.to]
        if (!a || !b) continue
        const seed = seedOf(`${edge.from}>${edge.to}`)
        let progress = (seconds * .14 + seed % 100 / 100) % 1
        if (to.activity === 'working' && from.activity !== 'working' && !edge.directed) progress = 1 - progress
        const point = curvePoint(a, edgeCurve(a, b, seed), b, progress)
        ctx.globalAlpha = .85; ctx.fillStyle = light ? '#8063c8' : '#e6dbff'
        ctx.beginPath(); ctx.arc(point.x, point.y, 2, 0, Math.PI * 2); ctx.fill()
      }
    }
    ctx.globalAlpha = 1; ctx.restore()
  }
}
