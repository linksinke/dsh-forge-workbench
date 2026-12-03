import type { NeuralNode } from './neural-graph.ts'
import { neuralAppearance } from './neural-appearance.ts'

export interface WaterMotion { x: number; y: number; vx: number; vy: number }
export const stillWater = (): WaterMotion => ({ x: 0, y: 0, vx: 0, vy: 0 })
const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, Number.isFinite(n) ? n : 0))

/** Fixed substeps keep the viscous return bounded after a background pause or slow frame. */
export function stepWater(state: WaterMotion, targetX: number, targetY: number, deltaSeconds: number): WaterMotion {
  const next = { ...state }, dt = Math.max(0, Math.min(.08, deltaSeconds || 0))
  const steps = Math.max(1, Math.ceil(dt / .008)), h = dt / steps
  const tx = clamp(targetX, 1), ty = clamp(targetY, 1)
  for (let i = 0; i < steps; i++) {
    next.vx += ((tx - next.x) * 8 - next.vx * 4.2) * h
    next.vy += ((ty - next.y) * 8 - next.vy * 4.2) * h
    next.x = clamp(next.x + next.vx * h, 1.08)
    next.y = clamp(next.y + next.vy * h, 1.08)
  }
  return next
}

/** Engine readiness lights the hub; actual work adds the larger, breathing spill of light. */
export function waterGlow(node: Pick<NeuralNode, 'kind' | 'activity' | 'color'>, runtimeLive: boolean, hubBusy: boolean) {
  const lit = neuralAppearance(node, runtimeLive).glowing
  const working = lit && (node.kind !== 'workspace' || hubBusy)
  return { lit, working, radius: working ? 5.8 : 2.5, strength: working ? 1 : .28 }
}
