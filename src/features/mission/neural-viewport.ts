import type { Point } from './neural-layout.ts'

export interface NeuralViewport { zoom: number; pan: Point }
export interface NeuralSize { width: number; height: number }
export const MIN_NEURAL_ZOOM = .35
export const MAX_NEURAL_ZOOM = 2.5
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value))
const clampBetween = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(Math.max(minimum, maximum), value))

/** 保留至少 40px 图面可达，避免连续拖动后整张图永久丢失。 */
export function boundedPan(pan: Point, zoom: number, width: number, height: number): Point {
  return { x: clamp(pan.x, Math.max(0, width * (1 + zoom) / 2 - 40)), y: clamp(pan.y, Math.max(0, height * (1 + zoom) / 2 - 40)) }
}

/** 指针下的图坐标保持不动；只有触及防丢边界时才收敛平移。 */
export function zoomNeuralAt(view: NeuralViewport, requested: number, cursor: Point, width: number, height: number): NeuralViewport {
  const zoom = Math.max(MIN_NEURAL_ZOOM, Math.min(MAX_NEURAL_ZOOM, requested))
  const ratio = zoom / view.zoom
  const pan = {
    x: cursor.x - width / 2 - (cursor.x - width / 2 - view.pan.x) * ratio,
    y: cursor.y - height / 2 - (cursor.y - height / 2 - view.pan.y) * ratio,
  }
  return { zoom, pan: boundedPan(pan, zoom, width, height) }
}

/** WheelEvent 三种 deltaMode 统一到像素，限制单次突发；触控板细滚动保留精度。 */
export function wheelZoomFactor(deltaY: number, mode: number, height: number) {
  const pixels = deltaY * (mode === 1 ? 16 : mode === 2 ? height : 1)
  return Math.exp(-Math.max(-240, Math.min(240, pixels)) * .0015)
}

/** 与 SVG 图层使用同一中心缩放变换，将节点图坐标投影到画布坐标。 */
export function neuralScreenPoint(point: Point, view: NeuralViewport, width: number, height: number): Point {
  return {
    x: width / 2 + view.pan.x + (point.x - width / 2) * view.zoom,
    y: height / 2 + view.pan.y + (point.y - height / 2) * view.zoom,
  }
}

/** 详情优先放在节点右侧；空间不足时翻到左侧，并始终限制在画布内。 */
export function nodeDetailPosition(anchor: Point, panel: NeuralSize, canvas: NeuralSize, gap = 16, inset = 12): Point {
  const right = anchor.x + gap
  const left = anchor.x - gap - panel.width
  const rightFits = right + panel.width <= canvas.width - inset
  const leftFits = left >= inset
  if (!rightFits && !leftFits) {
    const below = anchor.y + gap
    const above = anchor.y - gap - panel.height
    const belowFits = below + panel.height <= canvas.height - inset
    const aboveFits = above >= inset
    return {
      x: clampBetween(anchor.x - panel.width / 2, inset, canvas.width - panel.width - inset),
      y: belowFits ? below : aboveFits ? above : clampBetween(below, inset, canvas.height - panel.height - inset),
    }
  }
  return {
    x: rightFits ? right : left,
    y: clampBetween(anchor.y - Math.min(32, panel.height * .18), inset, canvas.height - panel.height - inset),
  }
}
