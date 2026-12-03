import type { NeuralEdge, NeuralNode } from './neural-graph.ts'

export interface Point { x: number; y: number }
export const seedOf = (id: string) => [...id].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0, 17)
export function nodeRadius(node: Pick<NeuralNode, 'kind'>) {
  return node.kind === 'workspace' ? 16 : node.kind === 'scene' ? 10 : node.kind === 'mission' || node.kind === 'command' ? 7 : 4.8
}

/** ID 排序的实际关系拓扑签名：轮询状态与文字修改不触发布局重新计算。 */
export function topologyKey(nodes: NeuralNode[], edges: NeuralEdge[]) {
  return JSON.stringify([nodes.map(node => [node.id, node.kind]).sort(), edges.map(edge => [edge.from, edge.to]).sort()])
}

/** 按实际场景关系分簇；未归属场景的官方会话靠近 DSH 中枢，其余孤立对象保留类型簇。 */
export function clusterLayout(nodes: NeuralNode[], edges: NeuralEdge[], width: number, height: number): Record<string, Point> {
  const sorted = [...nodes].sort((a, b) => a.id.localeCompare(b.id))
  const byId = new Map(sorted.map(node => [node.id, node]))
  const labelWidths = new Map(sorted.map(node => [node.id, Math.min(170, Math.max(52, [...node.title.slice(0, 16)].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 10.5 : 6), 0) + 14))]))
  const adjacent = new Map(sorted.map(node => [node.id, new Set<string>()]))
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue
    // 中枢的目录归属不参与分簇传播，否则所有场景会混成一团。
    if (edge.from === 'workspace:root' || edge.to === 'workspace:root') continue
    adjacent.get(edge.from)!.add(edge.to)
    adjacent.get(edge.to)!.add(edge.from)
  }
  const owners = new Map<string, string>()
  const queue: string[] = []
  sorted.filter(node => node.kind === 'scene').forEach(node => { owners.set(node.id, node.id); queue.push(node.id) })
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]
    for (const neighbor of [...adjacent.get(id)!].sort()) {
      if (owners.has(neighbor) || byId.get(neighbor)?.kind === 'workspace') continue
      owners.set(neighbor, owners.get(id)!)
      queue.push(neighbor)
    }
  }
  for (const node of sorted) if (!owners.has(node.id) && node.kind !== 'workspace') {
    owners.set(node.id, node.kind === 'session' ? 'workspace:root' : `unassigned:${node.kind}`)
  }
  const groups = [...new Set(owners.values())].sort()
  const center = { x: width / 2, y: height / 2 }
  const anchors = new Map<string, Point>()
  const outerGroups = groups.filter(group => group !== 'workspace:root')
  if (groups.includes('workspace:root')) anchors.set('workspace:root', center)
  outerGroups.forEach((group, index) => {
    const angle = -Math.PI / 2 + (index + .35) * Math.PI * 2 / Math.max(1, outerGroups.length)
    anchors.set(group, { x: center.x + Math.cos(angle) * Math.max(40, width * .32), y: center.y + Math.sin(angle) * Math.max(45, height * .32) })
  })
  const counters = new Map<string, number>()
  const positions: Record<string, Point> = {}
  const targets: Record<string, Point> = {}
  for (const node of sorted) {
    if (node.kind === 'workspace') { positions[node.id] = { ...center }; targets[node.id] = { ...center }; continue }
    const group = owners.get(node.id)!
    const anchor = anchors.get(group)!
    const index = counters.get(group) || 0
    counters.set(group, index + 1)
    const angle = index * 2.399963 + (seedOf(group) % 628) / 100
    const radius = node.id === group ? 0 : 30 + Math.sqrt(index) * 28
    const point = { x: anchor.x + Math.cos(angle) * radius, y: anchor.y + Math.sin(angle) * radius * .8 }
    positions[node.id] = point
    targets[node.id] = node.kind === 'scene' ? anchor : { x: anchor.x + Math.cos(angle) * radius * .95, y: anchor.y + Math.sin(angle) * radius * .8 }
  }
  // 有界的斥力／连边松弛仅在拓扑或区域尺寸改变时执行，不占动画帧。
  const links = edges.filter(edge => byId.has(edge.from) && byId.has(edge.to))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  // 内层 N² 斥力直接访问预索引数组，避免每轮百万级 Map 查找与短命对象分配。
  const indices = new Map(sorted.map((node, index) => [node.id, index]))
  const points = sorted.map(node => positions[node.id])
  const targetPoints = sorted.map(node => targets[node.id])
  const widths = sorted.map(node => labelWidths.get(node.id)!)
  const radii = sorted.map(node => nodeRadius(node))
  const indexedLinks = links.filter(edge => edge.from !== 'workspace:root' && edge.to !== 'workspace:root').map(edge => ({
    from: indices.get(edge.from)!, to: indices.get(edge.to)!, cross: owners.get(edge.from) !== owners.get(edge.to),
  }))
  const fx = new Float64Array(sorted.length), fy = new Float64Array(sorted.length)
  const margin = Math.min(44, width / 5, height / 5)
  for (let iteration = 0; iteration < 76; iteration++) {
    fx.fill(0); fy.fill(0)
    const alpha = 1 - iteration / 95
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j], ap = points[i], bp = points[j]
      let dx = bp.x - ap.x, dy = bp.y - ap.y
      if (Math.abs(dx) + Math.abs(dy) < .01) { dx = ((seedOf(a.id) % 23) + 1) / 23; dy = .7 }
      const d = Math.hypot(dx, dy)
      const clearance = a.kind === 'workspace' || b.kind === 'workspace' ? 90 : a.kind === 'scene' || b.kind === 'scene' ? 70 : 45
      const power = Math.min(7, 280 / Math.max(36, d * d) + Math.max(0, clearance - d) * .08) * alpha
      const x = dx / d * power, y = dy / d * power
      fx[i] -= x; fy[i] -= y
      fx[j] += x; fy[j] += y
      // 文字胶囊也参与避让，不能只保证光点不重叠。
      const labelDx = bp.x - ap.x
      const labelDy = bp.y + radii[j] * 2.8 - ap.y - radii[i] * 2.8
      const overlapX = (widths[i] + widths[j]) / 2 + 6 - Math.abs(labelDx)
      const overlapY = 35 - Math.abs(labelDy)
      if (overlapX > 0 && overlapY > 0) {
        const moveX = overlapX < overlapY * 1.4
        const amount = Math.min(7, (moveX ? overlapX : overlapY) * .2) * alpha
        const direction = (moveX ? labelDx : labelDy) >= 0 ? 1 : -1
        if (moveX) { fx[i] -= amount * direction; fx[j] += amount * direction }
        else { fy[i] -= amount * direction; fy[j] += amount * direction }
      }
    }
    for (const edge of indexedLinks) {
      const a = points[edge.from], b = points[edge.to]
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1
      const strength = (d - (edge.cross ? 170 : 80)) * (edge.cross ? .003 : .013) * alpha
      fx[edge.from] += dx / d * strength; fy[edge.from] += dy / d * strength
      fx[edge.to] -= dx / d * strength; fy[edge.to] -= dy / d * strength
    }
    for (let index = 0; index < sorted.length; index++) {
      const node = sorted[index]
      if (node.kind === 'workspace') continue
      const point = points[index], target = targetPoints[index]
      const anchorPull = node.kind === 'scene' ? .11 : .025
      point.x = Math.max(margin, Math.min(width - margin, point.x + fx[index] + (target.x - point.x) * anchorPull * alpha))
      point.y = Math.max(margin, Math.min(height - margin, point.y + fy[index] + (target.y - point.y) * anchorPull * alpha))
    }
  }
  return positions
}

export function edgeCurve(a: Point, b: Point, seed = 0) {
  const bend = ((seed % 3) - 1) * .065
  return { x: (a.x + b.x) / 2 - (b.y - a.y) * bend, y: (a.y + b.y) / 2 + (b.x - a.x) * bend }
}
export function curvePoint(a: Point, control: Point, b: Point, progress: number): Point {
  const u = 1 - progress
  return { x: u * u * a.x + 2 * u * progress * control.x + progress * progress * b.x, y: u * u * a.y + 2 * u * progress * control.y + progress * progress * b.y }
}
