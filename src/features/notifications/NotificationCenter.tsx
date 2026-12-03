import { useEffect, useId, useRef, useState } from 'react'
import { Activity, Bell, Check, CheckCheck, CircleCheck, CircleX, TriangleAlert, X } from 'lucide-react'
import type { AppData, WorkNotification } from '@/model'
import './notifications.css'

interface Props {
  data: AppData
  open: boolean
  onToggle: () => void
  onClose: () => void
  onRead: (id?: string) => void
  onOpen: (item: WorkNotification) => void
  placement?: 'header' | 'footer'
}

const icons = { info: Activity, success: CircleCheck, warning: TriangleAlert, error: CircleX }

export function NotificationCenter({ data, open, onToggle, onClose, onRead, onOpen, placement = 'header' }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const closeCallback = useRef(onClose)
  closeCallback.current = onClose
  const [unreadOnly, setUnreadOnly] = useState(false)
  const panelId = 'work-notifications-panel'
  const titleId = useId()
  const unread = data.notifications.filter(item => !item.read).length
  const items = unreadOnly ? data.notifications.filter(item => !item.read) : data.notifications
  const restoreFocus = () => {
    const target = placement === 'footer' ? document.querySelector<HTMLButtonElement>('[data-notification-trigger="footer"]') : bell.current
    target?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!open) return
    close.current?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-notification-trigger="footer"]')) return
      if (!container.current?.contains(event.target as Node)) closeCallback.current()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      closeCallback.current()
      restoreFocus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open, placement])

  return <div className="notification-center" ref={container}>
    <button className={`icon-button notification-bell ${open ? 'active' : ''}`} ref={bell} onClick={onToggle} title={unread ? `通知 · ${unread} 条未读` : '通知'} aria-label={unread ? `通知，${unread} 条未读` : '通知，无未读'} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}>
      <Bell size={20} />{unread > 0 && <i className="notification-unread-dot" aria-hidden="true" />}
    </button>
    {open && <section className={`notification-panel ${placement === 'footer' ? 'notification-panel-footer' : ''}`} id={panelId} role="dialog" aria-labelledby={titleId}>
      <header><div><h2 id={titleId}>通知</h2><span>{unread ? `${unread} 条未读` : '全部已读'}</span></div><button className="icon-button" ref={close} title="关闭通知" aria-label="关闭通知" onClick={() => { onClose(); restoreFocus() }}><X size={15} /></button></header>
      <div className="notification-tools"><button className={unreadOnly ? '' : 'selected'} onClick={() => setUnreadOnly(false)} aria-pressed={!unreadOnly}>全部</button><button className={unreadOnly ? 'selected' : ''} onClick={() => setUnreadOnly(true)} aria-pressed={unreadOnly}>未读</button><button className="notification-read-all" disabled={!unread} onClick={() => onRead()}><CheckCheck size={13} />全部已读</button></div>
      <div className="notification-list">
        {items.map(item => {
          const Icon = icons[item.level]
          const date = new Date(item.createdAt)
          const time = Number.isNaN(date.getTime()) ? '时间未记录' : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
          return <article className={`notification-item ${item.level} ${item.read ? 'read' : 'unread'}`} key={item.id}>
            <Icon size={17} className="notification-kind" />
            <button className="notification-content" onClick={() => onOpen(item)} title="查看对应目标或任务"><strong>{item.title}</strong><p>{item.detail}</p><footer><span>{data.scenes.find(scene => scene.id === item.sceneId)?.title || '原场景已移除'}</span><time dateTime={item.createdAt}>{time}</time></footer></button>
            {!item.read && <button className="notification-mark-read" title="标记为已读" aria-label={`标记已读：${item.title}`} onClick={() => onRead(item.id)}><Check size={12} /></button>}
          </article>
        })}
        {!items.length && <div className="notification-empty"><Bell size={29} /><strong>{unreadOnly ? '没有未读通知' : '暂无通知'}</strong><p>任务调度、结束和需要处理时，会在这里提醒。</p></div>}
      </div>
    </section>}
  </div>
}
