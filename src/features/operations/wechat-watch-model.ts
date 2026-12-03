/** 只读会话观察；此模块没有发送、回填输入框或打开消息的能力。 */
export type ConversationKind = 'contact' | 'group'
export type WatchChannel = 'wechat' | 'qq'
export const watchChannelLabels: Record<WatchChannel, string> = { wechat: '微信', qq: 'QQ / TIM' }
export const watchStorageKey = (root: string, channel: WatchChannel) => `forge:${channel}-watch:v1:${root.replaceAll('\\', '/')}`
export type Mention = 'me' | 'possible' | 'unknown'
export type WechatMessageKind = 'text' | 'voice' | 'voice-call' | 'video-call' | 'sticker' | 'red-packet' | 'file' | 'link' | 'image' | 'video' | 'unknown'
export interface WatchRule { name: string; kind: ConversationKind; mentionsOnly: boolean; identityId?: string; aliases?: string[] }
export interface IsolationRule { name: string; reason: 'work' | 'family' | 'other' }
export interface WatchConfig { version: 1; enabled: boolean; rules: WatchRule[]; isolated: IsolationRule[] }
export interface WatchRow {
  name: string; preview: string; kind: ConversationKind | 'unknown'; unread: boolean | null
  unreadCount: number | null; mentionedMe: boolean | null
  notificationId?: string
  possibleMention?: boolean
}
export interface WatchSnapshot {
  channel?: WatchChannel
  state: 'ready' | 'not-running' | 'window-unavailable' | 'accessibility-unavailable' | 'unsupported' | 'error'
  reason: string; version?: string; sourceSession: string; sampledAt: string; partial: boolean; items: WatchRow[]
  source?: 'uia' | 'notifications'
}
export interface WatchEvent {
  id: string; name: string; kind: ConversationKind; messageKind: WechatMessageKind
  preview: string; mention: Mention; signal: 'unread' | 'new'; unreadCount: number | null; observedAt: string
  identityId?: string; observedName?: string
}
export interface WatchMemory { sourceSession: string; previous: Record<string, WatchRow>; initializedNames: string[]; events: WatchEvent[] }
export const defaultWatchConfig = (): WatchConfig => ({ version: 1, enabled: false, rules: [], isolated: [] })
export const emptyWatchMemory = (): WatchMemory => ({ sourceSession: '', previous: Object.create(null), initializedNames: [], events: [] })
export const watchName = (value: string) => value.normalize('NFKC').trim()
export const ruleNames = (rule: WatchRule) => [...new Set([rule.name, ...(rule.aliases || [])].map(watchName))]
/** Isolation follows all explicitly linked aliases, including conflicting components. */
export function isolatedWatchNames(config: WatchConfig): Set<string> {
  const blocked = new Set(config.isolated.map(r => watchName(r.name)))
  const neighbors = new Map<string, Set<string>>()
  for (const rule of config.rules) {
    const names = ruleNames(rule), first = names[0]
    for (const name of names) {
      if (!neighbors.has(name)) neighbors.set(name, new Set())
      if (!neighbors.has(first)) neighbors.set(first, new Set())
      neighbors.get(name)!.add(first); neighbors.get(first)!.add(name)
    }
  }
  const queue = [...blocked]
  for (let i = 0; i < queue.length; i++) {
    for (const name of neighbors.get(queue[i]) || []) if (!blocked.has(name)) { blocked.add(name); queue.push(name) }
  }
  return blocked
}
export const isWatchIsolated = (config: WatchConfig, name: string) => isolatedWatchNames(config).has(watchName(name))
export const isChannelIsolated = (policies: Record<WatchChannel, WatchConfig>, channel: string, name: string) =>
  (channel === 'wechat' || channel === 'qq') && isWatchIsolated(policies[channel], name)
export const messageKindLabels: Record<WechatMessageKind, string> = { text: '文字', voice: '语音消息', 'voice-call': '语音电话', 'video-call': '视频电话', sticker: '表情包', 'red-packet': '红包', file: '文件', link: '超链接', image: '图片', video: '视频', unknown: '类型待确认' }

export function parseWatchConfig(value: unknown, strict = false): WatchConfig {
  const invalid = (): WatchConfig => { if (strict) throw new Error('消息规则格式无效或超出容量'); return defaultWatchConfig() }
  if (!value || typeof value !== 'object') return invalid()
  const v = value as Partial<WatchConfig>
  const validName = (name: unknown): name is string => typeof name === 'string' && watchName(name).length > 0 && watchName(name).length <= 128 && name.length <= 128 && !/[\r\n\0]/.test(name)
  if (v.version !== 1 || typeof v.enabled !== 'boolean' || !Array.isArray(v.rules) || !Array.isArray(v.isolated) || v.rules.length > 100 || v.isolated.length > 200 ||
    v.rules.some(r => !r || !validName(r.name) || !['contact', 'group'].includes(r.kind) || typeof r.mentionsOnly !== 'boolean' || r.identityId !== undefined && (typeof r.identityId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(r.identityId)) || r.aliases !== undefined && (!Array.isArray(r.aliases) || r.aliases.length > 8 || r.aliases.some(a => !validName(a)))) ||
    v.isolated.some(r => !r || !validName(r.name) || !['work', 'family', 'other'].includes(r.reason))) return invalid()
  return { version: 1, enabled: v.enabled, rules: v.rules.map(r => ({ name: watchName(r.name), kind: r.kind, mentionsOnly: r.kind === 'group' ? true : r.mentionsOnly, ...(r.identityId ? { identityId: r.identityId } : {}), ...(r.aliases ? { aliases: [...new Set(r.aliases.map(watchName))].filter(a => a !== watchName(r.name)) } : {}) })), isolated: v.isolated.map(r => ({ name: watchName(r.name), reason: r.reason })) }
}

export function watchRule(config: WatchConfig, row: Pick<WatchRow, 'name' | 'kind'>): WatchRule | undefined {
  const name = watchName(row.name)
  if (isWatchIsolated(config, name)) return undefined
  const matches = config.rules.filter(r => ruleNames(r).includes(name))
  if (matches.length !== 1) return undefined
  const rule = matches[0]
  return row.kind === 'unknown' || row.kind === rule.kind ? rule : undefined
}

/** Native helper accepts only exact names; expand BEFORE it can read a preview. */
export function nativeWatchConfig(config: WatchConfig): WatchConfig {
  const isolated = [...isolatedWatchNames(config)].map(name => ({ name, reason: config.isolated.find(r => watchName(r.name) === name)?.reason || 'other' as const }))
  const blocked = new Set(isolated.map(r => r.name))
  const names = new Map<string, WatchRule[]>()
  for (const rule of config.rules) for (const name of ruleNames(rule)) names.set(name, [...(names.get(name) || []), rule])
  const rules = [...names].flatMap(([name, owners]) => {
    return owners.length === 1 && !blocked.has(name) ? [{ name, kind: owners[0].kind, mentionsOnly: owners[0].kind === 'group' || owners[0].mentionsOnly }] : []
  })
  if (rules.length > 100 || isolated.length > 200) throw new Error('昵称展开后超出原生名单容量，请减少别名或规则')
  return { version: 1, enabled: config.enabled, rules, isolated }
}

export function addWatchAlias(config: WatchConfig, target: string, alias: string, identityId: string): WatchConfig {
  const rule = watchRule(config, { name: target, kind: 'unknown' })
  // Isolated contacts can be linked only through their unique canonical rule too.
  const matches = config.rules.filter(r => r.identityId === target || ruleNames(r).includes(watchName(target)))
  const selected = rule || (matches.length === 1 ? matches[0] : undefined)
  const normalized = watchName(alias)
  if (!selected) throw new Error('没有唯一的跟踪会话，请先核对完整名称或本地标识')
  if (!normalized || normalized.length > 128 || /[\r\n\0]/.test(normalized)) throw new Error('昵称别名无效')
  if (config.rules.some(r => r !== selected && ruleNames(r).includes(normalized))) throw new Error('此昵称已属于另一条规则，不能按昵称自动合并')
  if (ruleNames(selected).includes(normalized)) return config
  if ((selected.aliases?.length || 0) >= 8) throw new Error('每条规则最多8个别名')
  const next = { ...config, rules: config.rules.map(r => r === selected ? { ...r, identityId: r.identityId || identityId, aliases: [...(r.aliases || []), normalized] } : r) }
  nativeWatchConfig(next)
  return next
}

export function classifyWechatMessage(preview: string): WechatMessageKind {
  const text = preview.trim().replace(/^(?:\[有人@我\]|\[有人@所有人\])\s*/, '')
  if (!text) return 'unknown'
  if (/^\[(?:微信|QQ)?红包\]/.test(text)) return 'red-packet'
  if (/^(?:\[视频通话\]|视频通话[：:]|对方发起视频通话)/.test(text)) return 'video-call'
  if (/^(?:\[语音通话\]|语音通话[：:]|对方发起语音通话)/.test(text)) return 'voice-call'
  if (/^\[语音\]/.test(text)) return 'voice'
  if (/^\[(?:动画表情|表情|表情包|原创表情|魔法表情)\]/.test(text)) return 'sticker'
  if (/^\[文件\]/.test(text)) return 'file'
  if (/^\[(?:链接|小程序|网页)\]/.test(text) || /https?:\/\/\S+/i.test(text)) return 'link'
  if (/^\[图片\]/.test(text)) return 'image'
  if (/^\[视频\]/.test(text)) return 'video'
  if (/\p{Extended_Pictographic}/u.test(text) && /^[\p{Extended_Pictographic}\p{Emoji_Component}\p{Emoji_Presentation}\s\u200d\ufe0f]+$/u.test(text)) return 'sticker'
  return 'text'
}

export function visibleWatchEvents(config: WatchConfig, events: WatchEvent[]) {
  return events.filter(e => {
    const rule = watchRule(config, e)
    return rule && (!rule.mentionsOnly || e.mention === 'me' || e.mention === 'possible')
  })
}

/** 初次扫描只报告明确未读；后续预览变化/未读数增加才计新消息，绝不把所有历史当作新消息。 */
export function applyWatchSnapshot(config: WatchConfig, memory: WatchMemory, snapshot: WatchSnapshot, channel?: WatchChannel): WatchMemory {
  const events = visibleWatchEvents(config, memory.events)
  if (channel && snapshot.channel !== channel) return { ...memory, events }
  if (!config.enabled || snapshot.state !== 'ready') return { ...memory, events }
  const sameSession = memory.sourceSession === snapshot.sourceSession
  const previous = sameSession ? memory.previous : Object.create(null) as Record<string, WatchRow>
  const next: Record<string, WatchRow> = Object.create(null)
  const additions: WatchEvent[] = []
  const counts = new Map<string, number>()
  for (const row of snapshot.items) {
    const canonical = watchRule(config, row)?.name || watchName(row.name)
    counts.set(canonical, (counts.get(canonical) || 0) + 1)
  }
  for (const row of snapshot.items.slice(0, 200)) {
    const rule = watchRule(config, row)
    const name = rule?.name || watchName(row.name)
    if (!rule || counts.get(name) !== 1 || typeof row.preview !== 'string') continue
    const old = previous[name]
    const unreadIncrease = old && row.unreadCount !== null && old.unreadCount !== null && row.unreadCount > old.unreadCount
    const newNotification = snapshot.source === 'notifications' && sameSession && memory.initializedNames.includes(name) && row.notificationId && row.notificationId !== old?.notificationId
    const changed = Boolean(newNotification || (old && (row.preview !== old.preview || unreadIncrease)))
    const firstUnread = row.unread === true && (!old || old.unread !== true || (row.mentionedMe === true && old.mentionedMe !== true))
    next[name] = { ...row, name, preview: row.preview.slice(0, 500) }
    if (!firstUnread && !changed) continue
    const mention: Mention = row.mentionedMe === true ? 'me' : row.possibleMention === true ? 'possible' : 'unknown'
    if (rule.mentionsOnly && mention === 'unknown') continue
    const messageKind = classifyWechatMessage(row.preview)
    additions.push({ id: `${snapshot.sampledAt}:${name}`, name, kind: rule.kind, messageKind, mention,
      preview: messageKind === 'text' ? row.preview.slice(0, 160) : `[${messageKindLabels[messageKind]}]`,
      signal: changed ? 'new' : 'unread', unreadCount: row.unreadCount, observedAt: snapshot.sampledAt, ...(rule.identityId ? { identityId: rule.identityId } : {}), ...(watchName(row.name) !== name ? { observedName: watchName(row.name) } : {}) })
  }
  // 临时不可见的行保留基线，避免滚动回可见区域时重复报告；重新接入会换 sourceSession。
  const retained = Object.fromEntries(Object.entries(previous).filter(([, row]) => watchRule(config, row)))
  const initializedNames = config.rules.filter(rule => watchRule(config, { name: rule.name, kind: rule.kind })).map(rule => watchName(rule.name))
  return { sourceSession: snapshot.sourceSession, previous: { ...retained, ...next }, initializedNames, events: [...additions, ...(sameSession ? events : [])].slice(0, 100) }
}

