import { useEffect, useRef } from 'react'
import type { AppData } from '../../model'
import { useMessageWatchFeed } from './WechatWatch'
import { centerOfMessages, ingestCenterBatch, purgeCenterIsolation, watchCenterInputs } from './message-center'

/** Mounted for the whole app; switching tabs does not stop collection. */
export function MessageCenterCollector({ data, update, report }: { data: AppData; update: (fn: (data: AppData) => AppData) => void; report: (text: string) => void }) {
  const feeds = useMessageWatchFeed()
  const lastError = useRef('')
  useEffect(() => {
    if (!feeds) return
    const policies = { wechat: feeds.wechat.config, qq: feeds.qq.config }
    try {
      const observed = centerOfMessages(data.operations)
      const feedsInput = [{ channel: 'wechat' as const, events: feeds.wechat.events }, { channel: 'qq' as const, events: feeds.qq.events }]
      const proposed = ingestCenterBatch(observed, watchCenterInputs(observed, feedsInput, policies), policies)
      if (proposed === observed) return
      update(current => {
        const state = centerOfMessages(current.operations)
        const clean = purgeCenterIsolation(state, policies)
        const inputs = watchCenterInputs(clean, [{ channel: 'wechat', events: feeds.wechat.events }, { channel: 'qq', events: feeds.qq.events }], policies)
        const next = ingestCenterBatch(clean, inputs, policies)
        return next === state ? current : { ...current, operations: { ...current.operations, messageCenter: next } }
      })
      lastError.current = ''
    } catch (error) {
      const reason = String(error)
      if (lastError.current !== reason) { lastError.current = reason; report(reason) }
    }
  }, [data.operations.messageCenter, feeds?.wechat.config, feeds?.qq.config, feeds?.wechat.events, feeds?.qq.events])
  return null
}
