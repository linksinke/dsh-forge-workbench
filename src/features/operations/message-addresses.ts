import type { WatchChannel, ConversationKind } from './wechat-watch-model.ts'

/** Connector contract: names never form an authoritative routing address. */
export interface PlatformMessageAddress {
  channel: WatchChannel
  accountId: string
  kind: ConversationKind
  platformId: string
}
export interface NamedMessageAddress extends PlatformMessageAddress {
  nickname?: string
  remark?: string
  groupCard?: string
}
export function messageAddressKey(address: PlatformMessageAddress): string {
  if (!['wechat', 'qq'].includes(address.channel) || !['contact', 'group'].includes(address.kind) || [address.accountId, address.platformId].some(s => typeof s !== 'string' || !s.trim() || s.length > 256 || /[\x00-\x1f\x7f]/.test(s))) throw new Error('平台会话身份不完整，禁止以昵称代替账号或会话ID')
  return JSON.stringify([address.channel, address.accountId, address.kind, address.platformId])
}
export function resolveMessageName(items: NamedMessageAddress[], channel: WatchChannel, accountId: string, kind: ConversationKind, name: string) {
  const rows = items.filter(item => item.channel === channel && item.accountId === accountId && item.kind === kind && [item.nickname, item.remark, item.groupCard].includes(name))
  const unique = new Map(rows.map(row => [messageAddressKey(row), row]))
  return unique.size === 1 ? { state: 'unique' as const, address: [...unique.values()][0] } : { state: unique.size ? 'ambiguous' as const : 'missing' as const }
}
