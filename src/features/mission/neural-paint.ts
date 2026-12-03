import type { NeuralEdge, NeuralNode } from './neural-graph.ts'
import { curvePoint, edgeCurve, nodeRadius, seedOf, type Point } from './neural-layout.ts'
import { neuralAppearance } from './neural-appearance.ts'

export interface NeuralScene {
  nodes: NeuralNode[]
  edges: NeuralEdge[]
  positions: Record<string, Point>
  width: number
  height: number
  zoom: number
  pan: Point
  selected: string
  hovered: string
  runtimeLive?: boolean
}

const rgba = (hex: string, alpha: number) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`
const disk = (ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) => { ctx.beginPath(); ctx.arc(x, y, Math.max(.01, radius), 0, Math.PI * 2); ctx.fill() }
const stars = Array.from({ length: 96 }, (_, index) => Math.imul(seedOf(`forge-star-${index}`), 0x9e3779b1) >>> 0)

/** 图谱光晕与传播效果；星尘和海洋泡泡不进入业务图模型。 */
export function paintNeuralFrame(ctx: CanvasRenderingContext2D, scene: NeuralScene, seconds: number, light: boolean, reduced: boolean, options: { background?: boolean; activeRings?: boolean } = {}) {
  const { width, height, positions } = scene
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  if (options.background !== false) {
  ctx.fillStyle = light ? '#c9edf2' : '#0d0c16'
  ctx.fillRect(0, 0, width, height)
  const haze = ctx.createRadialGradient(width * .54, height * .51, 10, width * .54, height * .51, Math.max(width, height) * .65)
  haze.addColorStop(0, light ? '#eafafb' : '#1f1935')
  haze.addColorStop(.55, light ? '#d5f1f4' : '#151121')
  haze.addColorStop(1, light ? '#a9dbe4' : '#0d0c16')
  ctx.fillStyle = haze
  ctx.fillRect(0, 0, width, height)
  for (let index = 0; index < 96; index++) {
    const seed = stars[index]
    const x = (seed % 10009) / 10009 * width
    if (light) {
      if (index >= 7) continue
      const progress = reduced ? ((seed >>> 8) % 1000) / 1000 : (((seed >>> 8) % 1000) / 1000 + seconds * (.018 + index % 7 * .004)) % 1
      const y = height * (1.08 - progress * 1.2)
      const radius = 7 + ((seed >>> 18) % 22) / 2
      const membrane = ctx.createRadialGradient(x - radius * .28, y - radius * .3, radius * .04, x, y, radius)
      membrane.addColorStop(0, 'rgba(255,248,204,.11)')
      membrane.addColorStop(.18, 'rgba(238,253,255,.025)')
      membrane.addColorStop(.78, 'rgba(210,247,252,.018)')
      membrane.addColorStop(.9, 'rgba(224,251,255,.105)')
      membrane.addColorStop(1, 'rgba(224,251,255,0)')
      ctx.fillStyle = membrane; disk(ctx, x, y, radius)
      ctx.fillStyle = 'rgba(255,251,220,.13)'; disk(ctx, x - radius * .3, y - radius * .32, radius * .08)
    } else {
      const y = ((seed >>> 8) % 10007) / 10007 * height
      const opacity = reduced ? .3 : .16 + (Math.sin(seconds * .25 + index * 2.1) + 1) * .1
      ctx.fillStyle = `rgba(198,186,235,${opacity})`
      disk(ctx, x, y, index % 9 === 0 ? 1 : .5)
      if (index % 13 === 0) {
        ctx.fillRect(x - 3, y - .25, 6, .5)
        ctx.fillRect(x - .25, y - 3, .5, 6)
      }
    }
  }
  }

  ctx.save()
  ctx.translate(width / 2 + scene.pan.x, height / 2 + scene.pan.y)
  ctx.scale(scene.zoom, scene.zoom)
  ctx.translate(-width / 2, -height / 2)
  const nodes = new Map(scene.nodes.map(node => [node.id, node]))
  const focus = scene.hovered || scene.selected
  const neighborhood = new Set(focus ? [focus] : [])
  if (focus) for (const edge of scene.edges) {
    if (edge.from === focus) neighborhood.add(edge.to)
    if (edge.to === focus) neighborhood.add(edge.from)
  }
  const prominence = (id: string) => !focus || neighborhood.has(id) ? 1 : .24
  let pulses = 0
  for (const edge of scene.edges) {
    const a = positions[edge.from], b = positions[edge.to]
    if (!a || !b) continue
    const from = nodes.get(edge.from)!, to = nodes.get(edge.to)!
    const live = neuralAppearance(from, scene.runtimeLive).glowing && neuralAppearance(to, scene.runtimeLive).glowing
    const focused = edge.from === focus || edge.to === focus
    const color = edge.directed ? '#b393ef' : live ? '#a9b4ff' : '#9581be'
    const alpha = (focused ? .8 : live ? .48 : .23) * Math.min(prominence(edge.from), prominence(edge.to))
    const seed = seedOf(`${edge.from}>${edge.to}`)
    const control = edgeCurve(a, b, seed)
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(control.x, control.y, b.x, b.y)
    ctx.strokeStyle = rgba(light ? '#76649f' : color, alpha * (light ? 1.2 : 1))
    ctx.lineWidth = focused ? 1.5 : edge.directed ? 1 : .75
    ctx.setLineDash(edge.directed ? [2, 5] : [])
    ctx.stroke(); ctx.setLineDash([])
    if (edge.directed) {
      const offset = Math.min(.45, (nodeRadius(to) + 9) / (Math.hypot(b.x - a.x, b.y - a.y) || 1))
      const tip = curvePoint(a, control, b, 1 - offset)
      const angle = Math.atan2(b.y - control.y, b.x - control.x)
      ctx.beginPath(); ctx.moveTo(tip.x, tip.y)
      ctx.lineTo(tip.x - Math.cos(angle - .45) * 5, tip.y - Math.sin(angle - .45) * 5)
      ctx.lineTo(tip.x - Math.cos(angle + .45) * 5, tip.y - Math.sin(angle + .45) * 5)
      ctx.closePath(); ctx.fillStyle = rgba(color, alpha); ctx.fill()
    }
    if (live && !reduced && pulses++ < 96) {
      let progress = (seconds * .14 + seed % 100 / 100) % 1
      if (to.activity === 'working' && from.activity !== 'working' && !edge.directed) progress = 1 - progress
      const point = curvePoint(a, control, b, progress)
      const glow = ctx.createRadialGradient(point.x, point.y, 0, point.x, point.y, 7)
      glow.addColorStop(0, rgba('#e3d6ff', alpha)); glow.addColorStop(1, rgba('#b8a4ff', 0))
      ctx.fillStyle = glow; disk(ctx, point.x, point.y, 7)
      ctx.fillStyle = rgba(light ? '#8063c8' : '#e6dbff', alpha); disk(ctx, point.x, point.y, 1.8)
    }
  }
  for (const node of scene.nodes) {
    const point = positions[node.id]
    if (!point) continue
    const { x, y } = point
    const active = node.activity === 'working'
    const selected = node.id === focus
    const radius = nodeRadius(node)
    const appearance = neuralAppearance(node, scene.runtimeLive, light)
    if (!appearance.glowing) {
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = prominence(node.id)
      ctx.fillStyle = appearance.color; disk(ctx, x, y, radius)
      ctx.strokeStyle = light ? '#66758a' : selected ? '#9aabc3' : '#43536a'; ctx.lineWidth = selected ? 1.3 : .7
      ctx.beginPath(); ctx.arc(x, y, radius * (selected ? 1.7 : 1), 0, Math.PI * 2); ctx.stroke()
      continue
    }
    const breath = reduced ? 1 : 1 + Math.sin(seconds * (active ? 2.4 : .7) + seedOf(node.id) % 13) * (active ? .09 : .025)
    const alpha = prominence(node.id)
    const glowRadius = radius * (node.kind === 'workspace' ? 5.5 : 5.1) * breath
    ctx.globalAlpha = alpha
    ctx.globalCompositeOperation = light ? 'source-over' : 'lighter'
    const glow = ctx.createRadialGradient(x, y, 0, x, y, glowRadius)
    glow.addColorStop(0, rgba(node.color, light ? .48 : .7))
    glow.addColorStop(.23, rgba(node.color, light ? .18 : .38))
    glow.addColorStop(.57, rgba(node.color, light ? .06 : .1))
    glow.addColorStop(1, rgba(node.color, 0))
    ctx.fillStyle = glow; disk(ctx, x, y, glowRadius)
    ctx.globalCompositeOperation = 'source-over'
    ctx.strokeStyle = rgba(node.color, selected ? .95 : .28)
    ctx.lineWidth = selected ? 1.3 : .7
    ctx.beginPath(); ctx.arc(x, y, radius * 2.8, 0, Math.PI * 2); ctx.stroke()
    ctx.setLineDash([1, 4]); ctx.strokeStyle = rgba(node.color, .2)
    ctx.beginPath(); ctx.arc(x, y, radius * 3.7, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([])
    const orb = ctx.createRadialGradient(x - radius * .2, y - radius * .3, 0, x, y, radius)
    orb.addColorStop(0, '#ffffff'); orb.addColorStop(.25, '#f8fbff'); orb.addColorStop(.5, node.color); orb.addColorStop(1, rgba(node.color, .5))
    ctx.fillStyle = orb; disk(ctx, x, y, radius * breath)
    ctx.fillStyle = '#ffffff'; disk(ctx, x, y, radius * .23)
    if (options.activeRings !== false && (active || selected || node.activity === 'failed')) {
      const angle = reduced ? -.7 : seconds * (node.activity === 'failed' ? -.7 : .55) + seedOf(node.id) % 6
      ctx.strokeStyle = rgba(node.color, .92); ctx.lineWidth = 1.2
      ctx.beginPath(); ctx.arc(x, y, radius * 3.4 + 4, angle, angle + Math.PI * 1.35); ctx.stroke()
    }
  }
  ctx.globalAlpha = 1
  ctx.restore()
}
