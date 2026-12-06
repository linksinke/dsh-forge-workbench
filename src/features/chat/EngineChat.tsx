import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { Channel } from '@tauri-apps/api/core'
import { LoaderCircle, MessageSquare, RefreshCw } from 'lucide-react'
import { call, native } from '@/lib/native'
import type { EngineStatus } from '@/model'
import { inlineHostBounds, type InlineBounds } from './engine-ui-layout'
import { createNativeHostPlacement } from '@/lib/native-host-placement'
import { observeNativeHost } from '@/lib/native-host-events'
import { engineRefreshEvent, viewDataRefreshEvent } from '@/lib/viewport-refresh'
import { createHoldSpeech, type SpeechAction, type SpeechFrame } from './hold-speech'
import { ownedSession, type EngineUiSelection } from './engine-ui-ownership'
import { ChatWorkspaceBar, useChatWorkspace } from './ChatWorkspaceBar'
import './engine-chat.css'

export const EngineUiBlockedContext = createContext(false)
interface UiRequest { owner: string; scope: string; visible: boolean; bounds?: InlineBounds; sessionId?: string; reload?: boolean; compact?: boolean; hideHeader?: boolean }
// Placement is serialized; workbenches own independent native pages and selection state.
let queue: Promise<unknown> = Promise.resolve()
const synchronize = (request: UiRequest) => {
  const result = queue.catch(() => undefined).then(() => call('engine_ui_sync', { request }))
  queue = result.catch(() => undefined)
  return result
}

interface Props {
  scope?: string
  engine: EngineStatus
  sessionId?: string
  visible?: boolean
  compact?: boolean
  hideHeader?: boolean
  onSessionChange?: (id: string) => void
}

/** 官方完整 UI 的原生挂载区域，不使用 iframe，也不另建窗口。 */
export function EngineChat({ engine, scope = 'console', sessionId = '', visible = true, compact = true, hideHeader = true, onSessionChange }: Props) {
  const workspace = useChatWorkspace(scope, sessionId)
  const effectiveSession = workspace.binding?.status === 'verified' ? workspace.binding.sessionId : sessionId || workspace.savedSelection || ''
  const blocked = useContext(EngineUiBlockedContext)
  const host = useRef<HTMLDivElement>(null)
  const owner = useRef(crypto.randomUUID()).current
  const callback = useRef(onSessionChange)
  callback.current = onSessionChange
  const selected = useRef(sessionId)
  selected.current = effectiveSession
  const placeCurrent = useRef(() => {})
  const reloadWanted = useRef(false)
  const refreshSequence = useRef(0)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [revision, setRevision] = useState(0)
  const available = native && engine.status === 'running' && visible && !blocked
  const active = useRef(available); active.current = available
  useEffect(() => { placeCurrent.current() }, [effectiveSession])
  useEffect(() => {
    if (!available || !ready) return
    let disposed = false
    let off: (() => void) | undefined
    const speech = createHoldSpeech({
      deliver: frame => call('engine_ui_speech', { owner, frame }),
      stop: (runId, discard) => call('speech_cancel', { runId, discard }),
      recognize: (runId, onFrame) => {
        const channel = new Channel<SpeechFrame>()
        channel.onmessage = onFrame
        return call('speech_recognize', { runId, onEvent: channel })
      },
    })
    void listen<SpeechAction & { owner?: string; scope?: string }>('forge:engine-ui-speech', event => {
      if (active.current && event.payload.owner === owner && event.payload.scope === scope) speech.action(event.payload)
    })
      .then(dispose => { if (disposed) dispose(); else off = dispose }).catch(value => setError(String(value)))
    const hidden = () => { if (document.hidden) speech.cancel() }
    document.addEventListener('visibilitychange', hidden)
    return () => { disposed = true; off?.(); speech.dispose(); document.removeEventListener('visibilitychange', hidden) }
  }, [available, ready, sessionId, owner, scope, revision])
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
    void listen<EngineUiSelection>('forge:engine-ui-session', event => {
      const id = ownedSession(event.payload, owner, scope, active.current)
      if (!disposed && id && !workspace.binding) { callback.current?.(id); void workspace.remember(id).catch(reason => setError(String(reason))) }
    }).then(dispose => { if (disposed) dispose(); else off = dispose }).catch(value => setError(String(value)))
    return () => { disposed = true; off?.() }
  }, [owner, scope, workspace.binding?.id])

  useEffect(() => {
    if (!native) return
    if (!available) {
      void synchronize({ owner, scope, visible: false }).catch(value => setError(String(value)))
      return
    }
    const element = host.current
    if (!element) return
    setReady(false)
    setError('')
    const placement = createNativeHostPlacement({
      read: () => {
        const bounds = inlineHostBounds(element)
        const request = { owner, scope, visible: Boolean(bounds) && !document.hidden, bounds, sessionId: selected.current || undefined, reload: reloadWanted.current || undefined, compact, hideHeader }
        return { request, key: JSON.stringify([request, refreshSequence.current]) }
      },
      send: request => {
        if (request.reload) reloadWanted.current = false
        return synchronize(request)
      },
      success: result => {
        const value = result as { scope?: string; owner?: string; sessionId?: string; visible?: boolean }
        if (value.visible && (value.scope !== scope || value.owner !== owner)) throw new Error('当前原生壳尚不支持隔离对话，请构建一次新版壳后使用')
        setReady(true); setError('')
        if (!selected.current && value.sessionId && active.current) callback.current?.(value.sessionId)
      },
      failure: value => setError(String(value)),
    })
    placeCurrent.current = placement.place
    const unobserve = observeNativeHost(element, placement.place, placement.recover)
    return () => {
      placement.dispose()
      unobserve()
      placeCurrent.current = () => {}
      void synchronize({ owner, scope, visible: false }).catch(() => undefined)
    }
  }, [available, engine.pid, owner, scope, revision, compact, hideHeader])

  return <div className="engine-chat-host">
    <ChatWorkspaceBar scope={scope} sourceSession={sessionId} effectiveSession={effectiveSession} connected={native && engine.status === 'running' && engine.connected !== false} workspace={workspace}/>
    <div className="engine-chat-surface" ref={host} aria-label="内嵌 DeepSeek Harness 官方对话">
    {(!ready || error || engine.status !== 'running') && <div className="engine-chat-state" role="status">
      {engine.status === 'starting' || (available && !error) ? <LoaderCircle size={25} className="spin" /> : <MessageSquare size={25} />}
      <strong>{!native ? '请在桌面程序中使用官方对话' : error ? '官方页面暂未接通' : engine.status === 'running' ? '正在接入官方 DSH 对话' : engine.status === 'starting' ? '正在连接 DSH 引擎' : '等待官方引擎连接'}</strong>
      <p>{error || engine.lastError || engine.message || '正在加载中...'}</p>
      {error && <button onClick={() => setRevision(value => value + 1)}><RefreshCw size={14} />重新接入</button>}
    </div>}
    </div>
  </div>
}
