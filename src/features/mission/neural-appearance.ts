import type { NeuralNode } from './neural-graph.ts'

/** 选择/悬浮只改变交互边框；只有真实活动状态能够开启发光。 */
export function neuralAppearance(node: Pick<NeuralNode, 'kind' | 'activity' | 'color'>, runtimeLive = true, light = false) {
  const glowing = node.activity === 'working' && (node.kind === 'workspace' || runtimeLive)
  return { glowing, color: glowing ? node.color : light ? '#748195' : '#48586c', halo: glowing, pulse: glowing }
}
