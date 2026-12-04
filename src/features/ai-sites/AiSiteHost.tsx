import { useContext, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { LoaderCircle, RefreshCw } from 'lucide-react'
import { call, native } from '@/lib/native'
import { EngineUiBlockedContext } from '@/features/chat/EngineChat'
import { inlineHostBounds, type InlineBounds } from '@/features/chat/engine-ui-layout'
import { createNativeHostPlacement } from '@/lib/native-host-placement'
import { observeNativeHost } from '@/lib/native-host-events'
import { aiSite, type AiSiteId } from './ai-sites'

export interface SiteNavigation { id: string; action: 'navigate' | 'back' | 'forward' | 'reload'; url?: string }
export interface SiteLocation { site: AiSiteId; url: string; title?: string }
interface Request { site: AiSiteId; owner: string; visible: boolean; bounds?: InlineBounds; navigation?: SiteNavigation }
let queue: Promise<unknown> = Promise.resolve()
function synchronize(request: Request) {
  const result = queue.catch(() => undefined).then(() => call<{ url?: string }>('ai_browser_sync', { request }))
  queue = result.catch(() => undefined)
  return result
}

/** 子网页不拥有工作台 IPC；只回传地址与标题，遮挡与尺寸沿用全局宿主规则。 */
export function AiSiteHost({ site, navigation, onLocation }: { site: AiSiteId; navigation?: SiteNavigation; onLocation: (value: SiteLocation) => void }) {
  const blocked = useContext(EngineUiBlockedContext)
  const host = useRef<HTMLDivElement>(null)
  const owner = useRef(crypto.randomUUID()).current
  const wanted = useRef(navigation)
  wanted.current = navigation
  const callback = useRef(onLocation)
  callback.current = onLocation
  const placeCurrent = useRef(() => {})
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => { placeCurrent.current() }, [navigation])
  useEffect(() => {
    if (!native) return
    let disposed = false
    let off: (() => void) | undefined
    void listen<SiteLocation>('forge:ai-site-url', event => {
      if (!disposed && event.payload?.site === site && typeof event.payload.url === 'string') callback.current(event.payload)
    }).then(dispose => { if (disposed) dispose(); else off = dispose }).catch(value => setError(String(value)))
    return () => { disposed = true; off?.() }
  }, [site])
  useEffect(() => {
    if (!native) return
    if (blocked) { void synchronize({ site, owner, visible: false }).catch(value => setError(String(value))); return }
    const element = host.current
    if (!element) return
    setReady(false); setError('')
    const placement = createNativeHostPlacement({
      read: () => {
        const bounds = inlineHostBounds(element)
        const request = { site, owner, visible: Boolean(bounds) && !document.hidden, bounds, navigation: wanted.current }
        return { request, key: JSON.stringify(request) }
      },
      send: synchronize,
      success: result => { setReady(true); setError(''); if (result.url) callback.current({ site, url: result.url }) },
      failure: value => setError(String(value)),
    })
    placeCurrent.current = placement.place
    const unobserve = observeNativeHost(element, placement.place, placement.recover)
    return () => {
      placement.dispose(); unobserve(); placeCurrent.current = () => {}
      void synchronize({ site, owner, visible: false }).catch(() => undefined)
    }
  }, [site, owner, blocked, retry])

  return <div className="ai-site-host" ref={host} aria-label={`${aiSite(site).name}官网浏览区域`}>
    {(!ready || error) && <div className="ai-site-state" role="status">
      {!error && <LoaderCircle size={25} className="spin" />}
      <strong>{error ? '网页暂未接通' : `正在打开 ${aiSite(site).name}`}</strong>
      {error && <><p>{error}</p><button className="button" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} />重新接入</button></>}
    </div>}
  </div>
}
