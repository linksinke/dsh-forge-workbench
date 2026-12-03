import { useEffect, useRef } from 'react'
import type { NeuralScene } from './neural-paint'
import { createNeuralPainter } from './neural-renderer'

/** Canvas 发光网络 + SVG 语义交互；动画可失败恢复，后台和减少动态时停止循环。 */
export function NeuralCanvas({ scene }: { scene: NeuralScene }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const current = useRef(scene)
  current.current = scene
  const invalidate = useRef(() => {})
  useEffect(() => { invalidate.current() }, [scene])
  useEffect(() => {
    const element = canvas.current
    const ctx = element?.getContext('2d')
    if (!element || !ctx) return
    let raf = 0, last = -1000, warned = false, visible = true, dirty = true
    const start = performance.now()
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const render = createNeuralPainter()
    const paint = (now: number) => {
      try {
        const { width, height } = current.current
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const w = Math.round(width * dpr), h = Math.round(height * dpr)
        if (element.width !== w || element.height !== h) { element.width = w; element.height = h }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        render(ctx, current.current, Math.max(0, (now - start) / 1000), document.documentElement.dataset.theme === 'light', reduced.matches)
      } catch (error) { if (!warned) { warned = true; console.warn('神经画布绘制将于下一帧恢复', error) } }
    }
    const frame = (now: number) => {
      raf = 0
      if (document.hidden || !visible) return
      // 交互最多一帧绘制一次，空闲动效限 30fps；不再随每次 React 提交立即重复绘制。
      const fps = current.current.nodes.length > 60 ? 20 : 30
      if (dirty || now - last >= 1000 / fps - .5) { last = now; dirty = false; paint(now) }
      if (!reduced.matches) raf = requestAnimationFrame(frame)
    }
    const resume = () => {
      cancelAnimationFrame(raf); raf = 0; dirty = true
      if (document.hidden || !visible) return
      raf = requestAnimationFrame(frame)
    }
    invalidate.current = () => {
      dirty = true
      if (!raf && !document.hidden && visible) raf = requestAnimationFrame(frame)
    }
    const intersection = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; resume() })
    intersection.observe(element)
    const theme = new MutationObserver(() => invalidate.current())
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    document.addEventListener('visibilitychange', resume)
    reduced.addEventListener('change', resume)
    resume()
    return () => {
      cancelAnimationFrame(raf); intersection.disconnect(); theme.disconnect()
      document.removeEventListener('visibilitychange', resume); reduced.removeEventListener('change', resume)
      invalidate.current = () => {}
    }
  }, [])
  return <canvas className="neural-glow-canvas" ref={canvas} aria-hidden="true" />
}
