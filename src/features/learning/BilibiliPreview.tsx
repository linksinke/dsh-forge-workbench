import { useEffect, useRef, useState } from 'react'
import { ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import type { LearningSiteLocation, SiteNavigation } from './BilibiliSite'
import { initialPreviewHistory, navigatePreview } from './learning-browser-preview'


/**
 * 渲染 B 站官网内嵌预览区域，并在地址变化时同步浏览历史与加载状态。
 *
 * 预览直接加载官网，不代理网页、登录信息或脚本；加载超时或失败时提供重试与独立打开入口。
 *
 * @param navigation 当前站点导航信息，用于计算预览历史与目标地址。
 * @param onNavigate 地址变化时的回调，用于向上层同步当前浏览位置。
 * @returns 包含工具栏与 iframe 的官网预览组件。
 */
export function BilibiliPreview({ navigation, onNavigate }: { navigation: SiteNavigation; onNavigate: (location: LearningSiteLocation) => void }) {
  const [history, setHistory] = useState(() => navigatePreview(initialPreviewHistory(), navigation))
  const [phase, setPhase] = useState<'loading' | 'loaded' | 'slow' | 'error'>('loading')
  const callback = useRef(onNavigate); callback.current = onNavigate
  const url = history.urls[history.index]
  const sourceKey = `${history.index}:${history.revision}:${url}`
  useEffect(() => { setHistory(state => navigatePreview(state, navigation)) }, [navigation])
  useEffect(() => {
    setPhase('loading')
    callback.current({ url, title: '' })
    const timer = setTimeout(() => setPhase(value => value === 'loading' ? 'slow' : value), 15000)
    return () => clearTimeout(timer)
  }, [sourceKey, url])
  return <div className="learning-site-host learning-site-preview" aria-label="B 站官网浏览区域">
    <div className="learning-preview-toolbar">
      <span>{phase === 'loading' && <LoaderCircle size={12} className="spin" />}{phase === 'slow' ? '官网响应较慢，可重试或单独打开' : phase === 'error' ? '网页连接失败，可重试或单独打开' : '官网预览 · 记录视频时请粘贴视频链接'}</span>
      {(phase === 'error' || phase === 'slow') && <button onClick={() => setHistory(value => ({ ...value, revision: value.revision + 1 }))} title="重新加载官网"><RefreshCw size={12} />重试</button>}
      <a href={url} target="_blank" rel="noopener noreferrer" title="在独立页面打开 B 站官网"><ExternalLink size={12} />单独打开</a>
    </div>
    <iframe key={sourceKey} title="哔哩哔哩官网预览" src={url} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-downloads" onLoad={() => setPhase('loaded')} onError={() => setPhase('error')} />
  </div>
}
