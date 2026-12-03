import { useContext, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { BookOpen, LoaderCircle, RefreshCw } from 'lucide-react'
import { call, native } from '@/lib/native'
import { EngineUiBlockedContext } from '@/features/chat/EngineChat'
import { inlineHostBounds, nativeOverlayLayoutEvent, type InlineBounds } from '@/features/chat/engine-ui-layout'
import { bilibiliRefreshEvent } from '@/lib/viewport-refresh'
import { BilibiliPreview } from './BilibiliPreview'

export interface SiteNavigation { id: string; action: 'navigate' | 'back' | 'forward' | 'reload'; url?: string }
interface Request { owner: string; visible: boolean; bounds?: InlineBounds; navigation?: SiteNavigation }
let queue: Promise<unknown> = Promise.resolve()
const synchronize = (request: Request) => {
  const result = queue.catch(() => undefined).then(() => call('learning_browser_sync', { request }))
  queue = result.catch(() => undefined)
  return result
}

export interface LearningSiteLocation { url: string; title?: string }
export function BilibiliSite({ navigation, onNavigate }: { navigation: SiteNavigation; onNavigate: (location: LearningSiteLocation) => void }) {
  const blocked = useContext(EngineUiBlockedContext)
  const host = useRef<HTMLDivElement>(null)
  const owner = useRef(crypto.randomUUID()).current
  const [activeNavigation, setActiveNavigation] = useState(navigation)
  const wanted = useRef(activeNavigation)
  wanted.current = activeNavigation
  const callback = useRef(onNavigate)
  callback.current = onNavigate
  const placeCurrent = useRef(() => {})
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [retry, setRetry] = useState(0)
  const available = native && !blocked
  useEffect(() => { setActiveNavigation(navigation) }, [navigation])
  useEffect(() => { placeCurrent.current() }, [activeNavigation])
  useEffect(() => {
    const reload = () => setActiveNavigation({ id: crypto.randomUUID(), action: 'reload' })
    window.addEventListener(bilibiliRefreshEvent, reload)
    return () => window.removeEventListener(bilibiliRefreshEvent, reload)
  }, [])
  useEffect(() => {
    if (!native) return
    let disposed = false
    let off: (() => void) | undefined
    void listen<LearningSiteLocation>('forge:learning-url', event => {
      if (!disposed && typeof event.payload?.url === 'string') callback.current(event.payload)
    }).then(dispose => { if (disposed) dispose(); else off = dispose }).catch(value => setError(String(value)))
    return () => { disposed = true; off?.() }
  }, [])
  useEffect(() => {
    if (!native) return
    if (!available) {
      void synchronize({ owner, visible: false }).catch(value => setError(String(value)))
      return
    }
    const element = host.current
    if (!element) return
    let disposed = false
    let frame = 0
    let pending: Request | undefined
    let busy = false
    let previous = ''
    setReady(false)
    setError('')
    const drain = async () => {
      if (busy) return
      busy = true
      while (pending && !disposed) {
        const request = pending
        pending = undefined
        try {
          await synchronize(request)
          if (!disposed) { setReady(true); setError('') }
        } catch (value) { if (!disposed) setError(String(value)) }
      }
      busy = false
    }
    const place = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const bounds = inlineHostBounds(element)
        const request = { owner, visible: Boolean(bounds) && !document.hidden, bounds, navigation: wanted.current }
        const key = JSON.stringify(request)
        if (key === previous) return
        previous = key
        pending = request
        void drain()
      })
    }
    const observer = new ResizeObserver(place)
    observer.observe(element)
    placeCurrent.current = place
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.addEventListener(nativeOverlayLayoutEvent, place)
    document.addEventListener('visibilitychange', place)
    place()
    return () => {
      disposed = true
      pending = undefined
      placeCurrent.current = () => {}
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener(nativeOverlayLayoutEvent, place)
      document.removeEventListener('visibilitychange', place)
      void synchronize({ owner, visible: false }).catch(() => undefined)
    }
  }, [available, owner, retry])

  if (!native) return <BilibiliPreview navigation={activeNavigation} onNavigate={onNavigate} />
  return <div className="learning-site-host" ref={host} aria-label="B 站官网浏览区域">
    {(!ready || error) && <div className="learning-site-state" role="status">
      {native && !error ? <LoaderCircle size={28} className="spin" /> : <BookOpen size={30} />}
      <strong>{error ? '网页暂未接通' : '正在接入 B 站官网'}</strong>
      <p>{error || '正在准备学习网页。'}</p>
      {error && <button className="button" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} />重新接入</button>}
    </div>}
  </div>
}
