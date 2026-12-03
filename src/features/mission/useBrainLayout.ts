import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { parseBrainLayout, type BrainLayout } from './brain-layout'

export function useBrainLayout(root: string) {
  const key = 'forge:brain-layout:v1:' + root.replaceAll('\\', '/').replace(/\/+$/, '')
  const read = (name: string) => { try { return parseBrainLayout(localStorage.getItem(name)) } catch { return parseBrainLayout(null) } }
  const save = (value: { key: string; layout: BrainLayout }) => { try { localStorage.setItem(value.key, JSON.stringify(value.layout)) } catch { /* 存储不可用时本页仍可调整。 */ } }
  const [stored, setStored] = useState(() => ({ key, layout: read(key) }))
  const latest = useRef(stored)
  latest.current = stored
  const layout = stored.key === key ? stored.layout : read(key)
  useEffect(() => {
    const timer = setTimeout(() => save(stored), 150)
    return () => clearTimeout(timer)
  }, [stored])
  useEffect(() => {
    const flush = () => save(latest.current)
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
  }, [])
  const update = useCallback((patch: Partial<BrainLayout>) => setStored(current => ({ key, layout: { ...(current.key === key ? current.layout : read(key)), ...patch } })), [key])
  return [layout, update] as const
}

export function usePaneSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      setSize(current => current.width === rect.width && current.height === rect.height ? current : { width: rect.width, height: rect.height })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [ref])
  return size
}
