import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { LoaderCircle, MessageSquare, Mic, RefreshCw, Square } from 'lucide-react'
import { call, native } from '@/lib/native'
import type { EngineStatus } from '@/model'
import { inlineHostBounds, nativeOverlayLayoutEvent, type InlineBounds } from './engine-ui-layout'
import { engineRefreshEvent, viewDataRefreshEvent } from '@/lib/viewport-refresh'
import './engine-chat.css'

export const EngineUiBlockedContext = createContext(false)
interface UiRequest { owner: string; visible: boolean; bounds?: InlineBounds; sessionId?: string; reload?: boolean }
// 全页和大脑右栏共用一个原生页面，串行接管，避免旧宿主晚到的隐藏请求。
let queue: Promise<unknown> = Promise.resolve()
const synchronize = (request: UiRequest) => {
  const result = queue.catch(() => undefined).then(() => call('engine_ui_sync', { request }))
  queue = result.catch(() => undefined)
  return result
}

interface Props {
  engine: EngineStatus
  sessionId?: string
  visible?: boolean
  onSessionChange?: (id: string) => void
}

/** 官方完整 UI 的原生挂载区域，不使用 iframe，也不另建窗口。 */
export function EngineChat({ engine, sessionId = '', visible = true, onSessionChange }: Props) {
  const blocked = useContext(EngineUiBlockedContext)
  const host = useRef<HTMLDivElement>(null)
  const owner = useRef(crypto.randomUUID()).current
  const callback = useRef(onSessionChange)
  callback.current = onSessionChange
  const selected = useRef(sessionId)
  selected.current = sessionId
  const placeCurrent = useRef(() => {})
  const reloadWanted = useRef(false)
  const refreshSequence = useRef(0)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [revision, setRevision] = useState(0)
  const [speech, setSpeech] = useState<'idle' | 'listening' | 'inserting' | 'done' | 'error'>('idle')
  const [speechMessage, setSpeechMessage] = useState('语音输入')
  const speechActive = useRef(false)
  const available = native && engine.status === 'running' && visible && !blocked
  useEffect(() => { placeCurrent.current() }, [sessionId])
  useEffect(() => () => {
    if (speechActive.current) void call('speech_cancel').catch(() => undefined)
  }, [])
  useEffect(() => {
    if (!available) return
    const reload = () => { reloadWanted.current = true; refreshSequence.current++; placeCurrent.current() }
    window.addEventListener(engineRefreshEvent, reload)
    window.addEventListener(viewDataRefreshEvent, reload)
    return () => { window.removeEventListener(engineRefreshEvent, reload); window.removeEventListener(viewDataRefreshEvent, reload) }
  }, [available])

  useEffect(() => {
    if (!native) return
    let disposed = false
    let off: (() => void) | undefined
    void listen<string>('forge:engine-ui-session', event => {
      if (!disposed && typeof event.payload === 'string') callback.current?.(event.payload)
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
    let pending: UiRequest | undefined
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
        if (request.reload) reloadWanted.current = false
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
        const request = { owner, visible: Boolean(bounds) && !document.hidden, bounds, sessionId: selected.current || undefined, reload: reloadWanted.current || undefined }
        const key = JSON.stringify([request, refreshSequence.current])
        if (key === previous) return
        previous = key
        pending = request
        void drain()
      })
    }
    const observer = new ResizeObserver(place)
    placeCurrent.current = place
    observer.observe(element)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.addEventListener(nativeOverlayLayoutEvent, place)
    document.addEventListener('visibilitychange', place)
    place()
    return () => {
      disposed = true
      placeCurrent.current = () => {}
      pending = undefined
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener(nativeOverlayLayoutEvent, place)
      document.removeEventListener('visibilitychange', place)
      void synchronize({ owner, visible: false }).catch(() => undefined)
    }
  }, [available, engine.pid, owner, revision])

  const toggleSpeech = async () => {
    if (speech === 'listening') {
      setSpeechMessage('正在停止...')
      await call('speech_cancel').catch(() => undefined)
      return
    }
    if (!available || !ready || speech === 'inserting') return
    speechActive.current = true
    setSpeech('listening')
    setSpeechMessage('正在听写，完成后可继续编辑')
    try {
      const text = await call<string>('speech_recognize')
      setSpeech('inserting')
      setSpeechMessage('正在写入输入框')
      await call('engine_ui_insert_text', { text })
      setSpeech('done')
      setSpeechMessage('已写入输入框，请确认后发送')
    } catch (value) {
      const message = String(value)
      if (message.includes('语音输入已停止')) {
        setSpeech('idle')
        setSpeechMessage('语音输入')
      } else {
        setSpeech('error')
        setSpeechMessage(message)
      }
    } finally {
      speechActive.current = false
    }
  }

  return <div className="engine-chat-host">
    <div className="engine-chat-tools">
      <button
        type="button"
        className={speech === 'listening' ? 'is-recording' : ''}
        onClick={() => void toggleSpeech()}
        disabled={!available || !ready || speech === 'inserting'}
        title={speech === 'listening' ? '停止语音输入' : '语音输入转文字'}
        aria-label={speech === 'listening' ? '停止语音输入' : '语音输入转文字'}
      >
        {speech === 'listening' ? <Square size={14} /> : speech === 'inserting' ? <LoaderCircle size={14} className="spin" /> : <Mic size={14} />}
      </button>
      <span className={speech === 'error' ? 'is-error' : ''} role="status">{speechMessage}</span>
    </div>
    <div className="engine-chat-surface" ref={host} aria-label="内嵌 DeepSeek Harness 官方对话">
    {(!ready || error || engine.status !== 'running') && <div className="engine-chat-state" role="status">
      {engine.status === 'starting' || (available && !error) ? <LoaderCircle size={25} className="spin" /> : <MessageSquare size={25} />}
      <strong>{!native ? '请在桌面程序中使用官方对话' : error ? '官方页面暂未接通' : engine.status === 'running' ? '正在接入官方 DSH 对话' : engine.status === 'starting' ? '正在连接 DSH 引擎' : '等待官方引擎连接'}</strong>
      <p>{error || engine.lastError || engine.message || '官方会话、输入框、模型、插件与工作区将直接显示在这里。'}</p>
      {error && <button onClick={() => setRevision(value => value + 1)}><RefreshCw size={14} />重新接入</button>}
    </div>}
    </div>
  </div>
}
