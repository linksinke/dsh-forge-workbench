import type { NeuralEdge, NeuralNode } from './neural-graph.ts'
import { seedOf } from './neural-layout.ts'

export interface Point3 { x: number; y: number; z: number }
/** 稳定的球面分布，三个坐标均参与透视和相机旋转，不是平面 CSS 倾斜。 */
const sphere = (index: number, total: number, radius: number, phase = 0): Point3 => {
  const y = 1 - 2 * (index + .5) / Math.max(1, total)
  const ring = Math.sqrt(Math.max(0, 1 - y * y)), angle = index * 2.399963229728653 + phase
  return { x: Math.cos(angle) * ring * radius, y: y * radius, z: Math.sin(angle) * ring * radius }
}
export function spatialLayout(nodes: NeuralNode[], edges: NeuralEdge[]): Record<string, Point3> {
  const sorted = [...nodes].sort((a, b) => a.id.localeCompare(b.id))
  const adjacency = new Map(sorted.map(node => [node.id, new Set<string>()]))
  for (const edge of edges) {
    if (edge.from === 'workspace:root' || edge.to === 'workspace:root') continue
    adjacency.get(edge.from)?.add(edge.to); adjacency.get(edge.to)?.add(edge.from)
  }
  const owners = new Map<string, string>(), queue: string[] = []
  for (const node of sorted.filter(node => node.kind === 'scene')) { owners.set(node.id, node.id); queue.push(node.id) }
  for (let i = 0; i < queue.length; i++) for (const id of [...(adjacency.get(queue[i]) || [])].sort()) {
    if (!owners.has(id) && id !== 'workspace:root' && adjacency.has(id)) { owners.set(id, owners.get(queue[i])!); queue.push(id) }
  }
  for (const node of sorted) if (node.kind !== 'workspace' && !owners.has(node.id)) owners.set(node.id, `unassigned:${node.kind}`)
  const groups = [...new Set(owners.values())].sort()
  const anchors = new Map(groups.map((id, index) => [id, sphere(index, groups.length, 180, .4)]))
  const result: Record<string, Point3> = {}
  for (const node of sorted.filter(node => node.kind === 'workspace')) result[node.id] = { x: 0, y: 0, z: 0 }
  for (const group of groups) {
    const anchor = anchors.get(group)!, children = sorted.filter(node => owners.get(node.id) === group && node.id !== group)
    if (sorted.some(node => node.id === group)) result[group] = { ...anchor }
    children.forEach((node, index) => {
      const offset = sphere(index, children.length, 38 + Math.sqrt(index) * 12, seedOf(group) % 628 / 100)
      result[node.id] = { x: anchor.x + offset.x, y: anchor.y + offset.y, z: anchor.z + offset.z }
    })
  }
  return result
}

/** 初次取景同时考虑横纵视角，窄栏不会把两侧节点裁掉。 */
export function spatialCameraDistance(points: Record<string, Point3>, aspect: number, fov = 46): number {
  const radius = Math.max(80, ...Object.values(points).map(p => Math.hypot(p.x, p.y, p.z) + 30))
  const vertical = fov * Math.PI / 360
  const horizontal = Math.atan(Math.tan(vertical) * Math.max(.15, aspect))
  return radius / Math.sin(Math.min(vertical, horizontal)) * 1.12
}
