import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { Menu } from '@tauri-apps/api/menu'
import { LogicalPosition } from '@tauri-apps/api/dpi'
import { RefreshCw } from 'lucide-react'
import { native } from '@/lib/native'
import { isRefreshKey, type ViewportTarget } from '@/lib/viewport-refresh'
import './viewport-menu.css'

interface ViewportAction { target: ViewportTarget; action: 'menu' | 'refresh'; x: number; y: number }
interface Props { onRefresh: (target: ViewportTarget) => void; report: (message: string) => void }

/** 桌面使用原生工作台菜单，开发预览使用同含义的轻菜单。 */
export function ViewportMenu({ onRefresh, report }: Props) {
  const callbacks = useRef({ onRefresh, report })
  callbacks.current = { onRefresh, report }
  const [position, setPosition] = useState<{ x: number; y: number }>()
  const popup = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let disposed = false
    let nativeMenu: Promise<Menu> | undefined
    let unlisten: (() => void) | undefined
    let target: ViewportTarget = 'main'
    const open = (x: number, y: number, scope: ViewportTarget) => {
      target = scope
      if (native) {
        nativeMenu ??= Menu.new({ items: [
          { id: 'viewport-refresh', text: '刷新当前视图', action: () => callbacks.current.onRefresh(target) },
          { item: 'Separator' },
          { item: 'Cut', text: '剪切' }, { item: 'Copy', text: '复制' },
          { item: 'Paste', text: '粘贴' }, { item: 'SelectAll', text: '全选' },
        ] }).catch(error => { nativeMenu = undefined; throw error })
        void nativeMenu.then(menu => {
          if (!disposed) return menu.popup(new LogicalPosition(x, y))
        }).catch(error => callbacks.current.report(`右键菜单打开失败：${String(error)}`))
      } else setPosition({ x: Math.max(4, Math.min(x, innerWidth - 220)), y: Math.max(4, Math.min(y, innerHeight - 54)) })
    }
    const context = (event: MouseEvent) => {
      // 浏览器开发预览仍保留文本框的系统编辑菜单；桌面原生菜单包含编辑命令。
      if (!native && event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]')) return
      event.preventDefault()
      open(event.clientX, event.clientY, 'main')
    }
    const keyboard = (event: KeyboardEvent) => {
      if (isRefreshKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        setPosition(undefined)
        callbacks.current.onRefresh('main')
      } else if (event.key === 'Escape') setPosition(undefined)
    }
    const close = (event: PointerEvent) => { if (!popup.current?.contains(event.target as Node)) setPosition(undefined) }
    const closeOnMove = () => setPosition(undefined)
    document.addEventListener('contextmenu', context, true)
    window.addEventListener('keydown', keyboard, true)
    window.addEventListener('pointerdown', close)
    window.addEventListener('resize', closeOnMove)
    window.addEventListener('scroll', closeOnMove, true)
    if (native) void listen<ViewportAction>('forge:viewport-action', event => {
      const value = event.payload
      if (disposed || !value || !['engine', 'bilibili', 'ai-site'].includes(value.target)) return
      const host = document.querySelector(value.target === 'engine' ? '.engine-chat-host' : value.target === 'ai-site' ? '.ai-site-host' : '.learning-site-host')
      const rect = host?.getBoundingClientRect()
      if (!rect || rect.width < 1 || rect.height < 1) return
      if (value.action === 'refresh') callbacks.current.onRefresh(value.target)
      else if (value.action === 'menu' && Number.isFinite(value.x) && Number.isFinite(value.y)) {
        open(rect.x + Math.min(rect.width, Math.max(0, value.x)), rect.y + Math.min(rect.height, Math.max(0, value.y)), value.target)
      }
    }).then(off => { if (disposed) off(); else unlisten = off }).catch(error => callbacks.current.report(String(error)))
    return () => {
      disposed = true
      unlisten?.()
      document.removeEventListener('contextmenu', context, true)
      window.removeEventListener('keydown', keyboard, true)
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('resize', closeOnMove)
      window.removeEventListener('scroll', closeOnMove, true)
      void nativeMenu?.then(menu => menu.close()).catch(() => undefined)
    }
  }, [])
  useEffect(() => { if (position) popup.current?.querySelector('button')?.focus({ preventScroll: true }) }, [position])
  return position && <div className="viewport-context-menu" ref={popup} role="menu" aria-label="当前视图操作" style={{ left: position.x, top: position.y }}>
    <button role="menuitem" onClick={() => { setPosition(undefined); onRefresh('main') }}><RefreshCw size={15} /><span>刷新当前视图</span><kbd>Ctrl+R</kbd></button>
  </div>
}
