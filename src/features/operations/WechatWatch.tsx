import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Pause, Play, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { call, native } from '@/lib/native'
import { addWatchAlias, applyWatchSnapshot, defaultWatchConfig, emptyWatchMemory, isWatchIsolated, messageKindLabels, nativeWatchConfig, parseWatchConfig, visibleWatchEvents, watchName, watchRule, watchStorageKey, watchChannelLabels, type WatchChannel, type ConversationKind, type IsolationRule, type WatchConfig, type WatchSnapshot } from './wechat-watch-model'
import './wechat-watch.css'

function useMessageWatch(root: string, channel: WatchChannel) {
  const key = watchStorageKey(root, channel)
  const [config, setConfig] = useState(() => { try { return parseWatchConfig(JSON.parse(localStorage.getItem(key) || 'null')) } catch { return defaultWatchConfig() } })
  const [memory, setMemory] = useState(emptyWatchMemory)
  const [snapshot, setSnapshot] = useState<WatchSnapshot>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const current = useRef(config); current.current = config
  const inFlight = useRef(false)
  const generation = useRef(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    generation.current++
    setMemory(value => ({ ...value, events: visibleWatchEvents(config, value.events), previous: Object.fromEntries(Object.entries(value.previous).filter(([, row]) => watchRule(config, row))), initializedNames: value.initializedNames.filter(name => watchRule(config, { name, kind: 'unknown' })) }))
  }, [config, key])
  const poll = async () => {
    if (!native || inFlight.current) return
    inFlight.current = true; setBusy(true)
    const token = generation.current
    try {
      const result = await call<WatchSnapshot>('wechat_watch_poll', { request: { ...nativeWatchConfig(current.current), channel } })
      if (alive.current && token === generation.current) {
        if (result.channel !== channel) throw new Error('消息来源与当前渠道不一致，已拒绝导入')
        setSnapshot(result); setError('')
        setMemory(previous => applyWatchSnapshot(current.current, previous, result, channel))
      }
    } catch (reason) { if (alive.current && token === generation.current) {
      setError(String(reason))
      setSnapshot({ state: 'error', reason: `本次${watchChannelLabels[channel]}读取失败，尚未接通消息`, sourceSession: '', sampledAt: new Date().toISOString(), partial: false, items: [] })
    } }
    finally { inFlight.current = false; if (alive.current) setBusy(false) }
  }
  useEffect(() => {
    if (!config.enabled || !native) return
    void poll()
    const timer = setInterval(() => { void poll() }, 10_000)
    return () => clearInterval(timer)
  }, [config])
  const updateConfig = (value: WatchConfig): boolean => {
    try {
      const parsed = parseWatchConfig(value, true)
      nativeWatchConfig(parsed)
      localStorage.setItem(key, JSON.stringify(parsed))
      generation.current++
      current.current = parsed
      setConfig(parsed); setError('')
      return true
    } catch { setError('规则未能保存或别名超出容量，本次修改未生效。'); return false }
  }
  return { config, readConfig: () => current.current, updateConfig, snapshot, busy, error, poll, events: visibleWatchEvents(config, memory.events) }
}
type ChannelWatches = Record<WatchChannel, ReturnType<typeof useMessageWatch>>
const WatchContext = createContext<ChannelWatches | undefined>(undefined)
export const useWechatWatchPolicy = () => useContext(WatchContext)?.wechat.config || defaultWatchConfig()
export const useMessageWatchFeed = () => useContext(WatchContext)
export function useMessageWatchPolicies() {
  const watches = useContext(WatchContext)
  return { wechat: watches?.wechat.config || defaultWatchConfig(), qq: watches?.qq.config || defaultWatchConfig() }
}
export function WechatWatchStatus() {
  const watches = useContext(WatchContext)
  return <>{(['wechat', 'qq'] as const).map(channel => {
    const watch = watches?.[channel]
    const status = !watch?.config.enabled ? '已暂停' : watch.snapshot?.state === 'ready' ? watch.snapshot.source === 'notifications' ? '通知跟踪中' : '会话跟踪中' : '未接通'
    return <span key={channel}>{watchChannelLabels[channel]}只读：{status}</span>
  })}</>
}
export function WechatWatchProvider({ root, children }: { root: string; children: ReactNode }) {
  const wechat = useMessageWatch(root, 'wechat')
  const qq = useMessageWatch(root, 'qq')
  return <WatchContext.Provider value={{ wechat, qq }}>{children}</WatchContext.Provider>
}

export function WechatWatch() {
  const [channel, setChannel] = useState<WatchChannel>('wechat')
  return <div className="message-watch-workspace"><div className="message-watch-channels" role="group" aria-label="只读消息渠道">{(['wechat', 'qq'] as const).map(value => <button key={value} className="button" aria-pressed={channel === value} onClick={() => setChannel(value)}>{watchChannelLabels[value]}</button>)}<small>两个渠道独立配置，切换后继续后台跟踪</small></div><MessageWatchPanel key={channel} channel={channel} /></div>
}
function MessageWatchPanel({ channel }: { channel: WatchChannel }) {
  const watch = useContext(WatchContext)?.[channel]
  const label = watchChannelLabels[channel]
  const [name, setName] = useState('')
  const [kind, setKind] = useState<ConversationKind>('contact')
  const [isolation, setIsolation] = useState('')
  const [reason, setReason] = useState<IsolationRule['reason']>('work')
  const [aliasTarget, setAliasTarget] = useState('')
  const [alias, setAlias] = useState('')
  const [aliasError, setAliasError] = useState('')
  if (!watch) return <p className="wechat-watch-note">{label}只读接入需要打开完整工作台。</p>
  const { config, updateConfig, snapshot, busy, error, events } = watch
  const status = !native ? `浏览器预览 · 尚未接入${label}` : snapshot?.state === 'ready' ? snapshot.source === 'notifications' ? config.enabled ? '系统通知跟踪中 · 未读列表不可用' : '系统通知可用 · 跟踪已暂停' : config.enabled ? '会话预览跟踪中 · 未读需明确标记' : '可以读取 · 跟踪已暂停' : snapshot?.reason || `尚未检测${label}`
  const add = (type: 'track' | 'isolate') => {
    const value = watchName(type === 'track' ? name : isolation)
    if (!value || value.length > 128 || /[\r\n\0]/.test(value)) return
    if (type === 'track') { updateConfig({ ...config, rules: [...config.rules.filter(r => watchName(r.name) !== value), { ...config.rules.find(r => watchName(r.name) === value), identityId: config.rules.find(r => watchName(r.name) === value)?.identityId || crypto.randomUUID(), name: value, kind, mentionsOnly: kind === 'group' }] }); setName('') }
    else { updateConfig({ ...config, isolated: [...config.isolated.filter(r => watchName(r.name) !== value), { name: value, reason }] }); setIsolation('') }
  }
  return <section className="wechat-watch" aria-label={`${label}只读跟踪`}>
    <header className="wechat-watch-header"><div><strong>{label}只读跟踪</strong><span role="status">{status}{snapshot?.version ? ` · ${snapshot.version}` : ''}</span></div><button className="button" disabled={!native || busy} onClick={() => { void watch.poll() }}><RefreshCw size={13} className={busy ? 'spin' : ''} />检测接入</button><button className="button" disabled={!native || (!config.enabled && !config.rules.length)} onClick={() => updateConfig({ ...config, enabled: !config.enabled })}>{config.enabled ? <Pause size={13} /> : <Play size={13} />}{config.enabled ? '暂停跟踪' : '开始只读跟踪'}</button></header>
    <div className="wechat-watch-note"><ShieldCheck size={14} /><span>自动回复关闭 · 仅观察会话列表 · 隔离名单优先 · 观察记录不自动交给模型</span></div>
    {error && <p role="alert" className="wechat-watch-error">{error}</p>}
    <div className="wechat-watch-rules">
      <section><h3>跟踪会话</h3><p>填写{label}中完整的会话名称。私聊观察未读与新消息，群聊只关注提及提示，未确认的标为待核对。</p><form onSubmit={event => { event.preventDefault(); add('track') }}><input aria-label="跟踪会话名称" maxLength={128} value={name} onChange={event => setName(event.target.value)} placeholder="会话完整名称" /><select aria-label="跟踪会话类型" value={kind} onChange={event => setKind(event.target.value as ConversationKind)}><option value="contact">联系人</option><option value="group">群聊 · 提及提醒</option></select><button className="button" disabled={!name.trim() || config.rules.length >= 100}>添加</button></form><ul>{config.rules.map(rule => <li key={rule.name}><span>{rule.name}<small>{isWatchIsolated(config, rule.name) ? '已隔离 · 不采集' : rule.kind === 'group' ? '群聊 · 提及提醒' : '联系人 · 未读/新消息'}</small></span><button className="icon-button" aria-label={`移除跟踪 ${rule.name}`} onClick={() => updateConfig({ ...config, rules: config.rules.filter(r => r.name !== rule.name) })}><X size={13} /></button></li>)}</ul></section>
      <section><h3>隔离名单</h3><p>工作群、家人和指定联系人不会进入跟踪收件箱；同名规则冲突时，隔离优先。</p><form onSubmit={event => { event.preventDefault(); add('isolate') }}><input aria-label="隔离会话名称" maxLength={128} value={isolation} onChange={event => setIsolation(event.target.value)} placeholder="需要隔离的完整名称" /><select aria-label="隔离原因" value={reason} onChange={event => setReason(event.target.value as IsolationRule['reason'])}><option value="work">工作群/同事</option><option value="family">家人</option><option value="other">其他</option></select><button className="button" disabled={!isolation.trim() || config.isolated.length >= 200}>隔离</button></form><ul>{config.isolated.map(rule => <li key={rule.name}><span>{rule.name}<small>{{work:'工作隔离',family:'家人隔离',other:'指定隔离'}[rule.reason]}</small></span><button className="icon-button" aria-label={`解除隔离 ${rule.name}`} onClick={() => updateConfig({ ...config, isolated: config.isolated.filter(r => r.name !== rule.name) })}><X size={13} /></button></li>)}</ul></section>
    </div>
    <section className="watch-aliases" aria-label={`${label}昵称映射`}><h3>昵称与备注映射</h3><p className="wechat-watch-note">仅按你确认的完整名称关联；重名不自动合并。本地标识不等于平台账号ID，账号和联系人仍需核对。</p><form onSubmit={event => {
      event.preventDefault()
      try { const next = addWatchAlias(watch.readConfig(), aliasTarget, alias, crypto.randomUUID()); if (updateConfig(next)) { setAlias(''); setAliasError('') } }
      catch (e) { setAliasError(String(e)) }
    }}><select aria-label="别名对应的跟踪会话" value={aliasTarget} onChange={e => setAliasTarget(e.target.value)}><option value="">选择已核对的会话</option>{config.rules.map((r, i) => <option key={`${r.name}:${i}`} value={r.identityId || r.name}>{r.name}</option>)}</select><input aria-label="新增昵称或备注别名" value={alias} maxLength={128} onChange={e => setAlias(e.target.value)} placeholder="客户端里当前显示的完整名称" /><button className="button" disabled={!aliasTarget || !alias.trim()}>关联别名</button></form>{aliasError && <p role="alert" className="wechat-watch-error">{aliasError}</p>}<ul>{config.rules.filter(r => r.aliases?.length).map(r => <li key={r.name}><strong>{r.name}</strong>：{r.aliases!.join('、')}<small>本地标识 {r.identityId || '待建立'} · 平台身份未核实</small></li>)}</ul></section>
    <div className="wechat-type-list" aria-label="消息类型处理">{Object.entries(messageKindLabels).filter(([id]) => id !== 'unknown').map(([id, label]) => <span key={id}>{label}</span>)}<small>附件仅标注类型；不自动接听、领取、下载或打开。</small></div>
    <div className="wechat-watch-events" aria-label="新消息与未读观察记录">
      {!events.length ? <p>尚无可核实的新消息或未读记录。首次检测建立基线，未读状态不明的历史不会当作新消息。</p> : events.map(event => <article key={event.id}><header><strong>{event.name}</strong><span>{event.signal === 'unread' ? '未读' : '新动态'}{event.mention === 'me' ? ' · @我' : event.mention === 'possible' ? ' · 疑似@我，待核对' : ''} · {messageKindLabels[event.messageKind]}</span><time>{new Date(event.observedAt).toLocaleTimeString()}</time></header><p>{event.preview}</p></article>)}
    </div>
    <p className="wechat-watch-footnote">只观察当前可访问的会话列表，不点击聊天或改变已读状态。预览变化记为新动态，无法核实发送方向；无明确标记时不推测未读数。会话列表不可读时尝试系统通知。通知来源只捕捉新提醒，不能核实完整未读数；纯文字提及标记需人工核对。同名或更名会话请重新核对规则，此处观察记录仅保留本次运行内最近100条；开启统一汇入后，收录的消息另行保存在本地消息中心。</p>
  </section>
}
