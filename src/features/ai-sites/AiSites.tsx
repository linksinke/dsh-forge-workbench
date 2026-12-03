import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, Home, RefreshCw, X } from 'lucide-react'
import { call, native } from '@/lib/native'
import { aiSite, aiSiteRefreshEvent, type AiSiteId } from './ai-sites'
import { AiSiteHost, type SiteLocation, type SiteNavigation } from './AiSiteHost'
import './ai-sites.css'

export function AiSites({ site, onClose }: { site: AiSiteId; onClose: () => void }) {
  const current = aiSite(site)
  const [locations, setLocations] = useState<Partial<Record<AiSiteId, SiteLocation>>>({})
  const [actions, setActions] = useState<Partial<Record<AiSiteId, SiteNavigation>>>({})
  const [openError, setOpenError] = useState('')
  const action = (type: SiteNavigation['action'], url?: string) => setActions(value => ({ ...value, [site]: { id: crypto.randomUUID(), action: type, url } }))
  useEffect(() => {
    const refresh = () => action('reload')
    window.addEventListener(aiSiteRefreshEvent, refresh)
    return () => window.removeEventListener(aiSiteRefreshEvent, refresh)
  }, [site])
  const location = locations[site]
  return <section className="ai-sites" aria-label={`${current.name}网页工作区`}>
    <header className="ai-site-toolbar">
      <div className="ai-site-identity"><img src={current.icon} alt="" /><strong>{current.name}</strong></div>
      <div className="ai-site-controls">
        <button className="icon-button" aria-label="网页后退" disabled={!native} onClick={() => action('back')}><ArrowLeft size={16} /></button>
        <button className="icon-button" aria-label="网页前进" disabled={!native} onClick={() => action('forward')}><ArrowRight size={16} /></button>
        <button className="icon-button" aria-label="刷新AI网页" title="刷新当前网页" onClick={() => action('reload')}><RefreshCw size={16} /></button>
        <button className="icon-button" aria-label="打开AI官网首页" title="官网首页" onClick={() => action('navigate', current.url)}><Home size={16} /></button>
      </div>
      <span className="ai-site-address" title={location?.url || current.url}>{location?.url || current.url}</span>
      <a className="icon-button" href={current.url} target="_blank" rel="noreferrer" aria-label="在浏览器打开官网" title="在浏览器打开官网" onClick={event => {
        if (!native) return
        event.preventDefault()
        void call('ai_browser_open', { siteId: site, address: current.url }).then(() => setOpenError('')).catch(error => setOpenError(String(error)))
      }}><ExternalLink size={16} /></a>
      <button className="icon-button" onClick={onClose} title="返回工作台" aria-label="关闭AI网页"><X size={17} /></button>
    </header>
    {openError && <p className="error-banner" role="status">{openError}</p>}
    {native ? <AiSiteHost key={site} site={site} navigation={actions[site]} onLocation={value => setLocations(previous => ({ ...previous, [value.site]: value }))} />
      : <div className="ai-preview"><p>若官网限制网页嵌入，可使用右上角“在浏览器打开官网”。桌面版在工作台内打开独立网页。</p><iframe key={`${site}:${actions[site]?.id || ''}`} src={current.url} title={`${current.name}官网`} allow="clipboard-write; fullscreen" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="strict-origin-when-cross-origin" /></div>}
  </section>
}
