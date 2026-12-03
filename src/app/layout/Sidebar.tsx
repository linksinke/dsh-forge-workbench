/**
 * 顶部图标带：家与DSH引擎固定，其余入口可拖拽排序；选中与运行状态独立展示。
 */

import { useState, type CSSProperties, type DragEvent, type PointerEvent, type ReactNode } from 'react'
import {
  FileText,
  Home,
  BrainCircuit,
  BriefcaseBusiness,
  ListTodo,
  MessageSquare,
  Network,
  Settings,
  WandSparkles,
  Telescope,
} from 'lucide-react'
import { fixedNavigationOrder, isFixedNavigationPage, normalizeNavigationOrder, pageLabels, type AppData, type Bootstrap, type Page } from '@/model'
import { moveNavigationItem, type NavigationDropSide } from './navigation'
import './sidebar.css'

function BilibiliIcon({ size = 19 }: { size?: number }) {
  return (
    <svg className="bilibili-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m8 3 2 3m6-3-2 3M5 6.5h14a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 12v2m8-2v2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

const icons: Partial<Record<Page, ReactNode>> = {
  home: <Home size={18} />,
  neural: <BrainCircuit size={20} />,
  chat: <MessageSquare size={18} />,
  operations: <BriefcaseBusiness size={18} />,
  learning: <BilibiliIcon />,
  exploration: <Telescope size={19} />,
  documents: <FileText size={18} />,
  knowledge: <Network size={18} />,
  tasks: <ListTodo size={18} />,
  review: <WandSparkles size={18} />,
  settings: <Settings size={18} />,
}

interface SidebarProps {
  data: AppData
  boot: Bootstrap
  page: Page
  onNavigate: (page: Page) => void
  onReorder: (order: Page[]) => void
  workingPages: Page[]
}

export function Sidebar({
  data,
  boot,
  page,
  onNavigate,
  onReorder,
  workingPages,
}: SidebarProps) {
  const [dragging, setDragging] = useState<Page | null>(null)
  const [drop, setDrop] = useState<{ page: Page; side: NavigationDropSide } | null>(null)
  const [waveOffsets, setWaveOffsets] = useState<Partial<Record<Page, number>>>({})
  const openTasks = data.tasks.filter((task) => task.status !== 'done').length
  const operationsPending = data.operations.messages.filter(item => !item.isGroup && ['pending', 'drafted'].includes(item.state)).length + data.operations.payments.filter(item => !['reconciled', 'reversed'].includes(item.status)).length
  const order = normalizeNavigationOrder(data.navigationOrder)

  const moveWave = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch' || dragging) return
    const next: Partial<Record<Page, number>> = {}
    event.currentTarget.querySelectorAll<HTMLButtonElement>('.nav-item[draggable="true"]').forEach(item => {
      const target = item.dataset.page as Page | undefined
      if (!target) return
      const bounds = item.getBoundingClientRect()
      const distance = Math.abs(event.clientX - (bounds.left + bounds.width / 2))
      const influence = Math.max(0, 1 - distance / 118)
      next[target] = Math.round(-4 * Math.sin(influence * Math.PI / 2))
    })
    setWaveOffsets(next)
  }

  const reorder = (source: Page, target: Page, side: NavigationDropSide) => {
    const next = moveNavigationItem(order, source, target, side)
    if (next !== order) onReorder(next)
    setDrop(null)
  }

  const dragOver = (event: DragEvent<HTMLButtonElement>, target: Page) => {
    if (!dragging || dragging === target || isFixedNavigationPage(target)) { setDrop(null); return }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const bounds = event.currentTarget.getBoundingClientRect()
    setDrop({ page: target, side: event.clientX < bounds.left + bounds.width / 2 ? 'before' : 'after' })
  }

  const renderItem = (target: Page) => {
    const fixed = isFixedNavigationPage(target)
    const working = workingPages.includes(target)
    const title = target === 'tasks' && openTasks ? `${pageLabels[target]} · ${openTasks} 项未完成` : target === 'operations' && operationsPending ? `${pageLabels[target]} · ${operationsPending} 项待处理` : pageLabels[target]
    return (
    <button
      key={target}
      data-page={target}
      className={`nav-item ${fixed ? 'fixed' : ''} ${page === target ? 'active' : ''} ${working ? 'working' : ''} ${dragging === target ? 'dragging' : ''} ${drop?.page === target ? `drop-${drop.side}` : ''}`}
      style={{ '--wave-y': `${waveOffsets[target] || 0}px` } as CSSProperties}
      title={`${title}${working ? ' · 正在工作' : ''}${fixed ? ' · 固定入口' : ' · 可拖拽调整位置'}`}
      aria-label={pageLabels[target]}
      aria-current={page === target ? 'page' : undefined}
      aria-grabbed={fixed ? undefined : dragging === target}
      draggable={!fixed}
      onClick={() => onNavigate(target)}
      onDragStart={event => {
        if (fixed) { event.preventDefault(); return }
        setDragging(target)
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', target)
      }}
      onDragOver={event => dragOver(event, target)}
      onDrop={event => {
        event.preventDefault()
        if (fixed) { setDrop(null); return }
        const source = dragging || event.dataTransfer.getData('text/plain') as Page
        const bounds = event.currentTarget.getBoundingClientRect()
        if (source) reorder(source, target, event.clientX < bounds.left + bounds.width / 2 ? 'before' : 'after')
      }}
      onDragEnd={() => { setDragging(null); setDrop(null) }}
      onKeyDown={event => {
        if (fixed) return
        if (!event.ctrlKey || !event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        const neighbor = order[order.indexOf(target) + (event.key === 'ArrowLeft' ? -1 : 1)]
        if (neighbor) reorder(target, neighbor, event.key === 'ArrowLeft' ? 'before' : 'after')
      }}
    >
      <span className="nav-icon" aria-hidden="true">{icons[target]}</span>
      <span className="nav-label" aria-hidden="true">{pageLabels[target]}</span>
      {target === 'tasks' && openTasks > 0 && <em>{openTasks}</em>}
      {target === 'operations' && operationsPending > 0 && <em>{operationsPending}</em>}
    </button>
    )
  }

  return (
    <aside className="sidebar top-navigation">
      <div className="brand" title={`DSH Forge · v${boot.version}`} aria-label="DSH Forge">
        <div className="brand-mark">F</div>
        <span>工作台</span>
      </div>

      <nav aria-label="工作台导航" onPointerMove={moveWave} onPointerLeave={() => setWaveOffsets({})}>
        <div className="nav-fixed-items" role="group" aria-label="固定入口">{fixedNavigationOrder.map(renderItem)}</div>
        <span className="nav-group-divider" role="separator" aria-orientation="vertical" aria-label="固定入口与可拖动入口分隔" />
        <div className="nav-movable-items" role="group" aria-label="可拖动入口">{order.filter(target => !isFixedNavigationPage(target)).map(renderItem)}</div>
      </nav>
    </aside>
  )
}
