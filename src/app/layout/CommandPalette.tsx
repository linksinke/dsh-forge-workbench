/**
 * Ctrl+K 搜索面板：页面、文档、学习、任务统一检索。
 */

import { ArrowRight, Search } from 'lucide-react'
import { Modal } from '@/components/ui'
import type { Page } from '@/model'
import { CommandConsole, type CommandServices } from '@/features/commands/CommandConsole'

export interface PaletteItem {
  id: string
  title: string
  kind: string
  page: Page
}

interface CommandPaletteProps {
  query: string
  items: PaletteItem[]
  onQueryChange: (value: string) => void
  onSelect: (item: PaletteItem) => void
  onClose: () => void
  services?: CommandServices
}

export function CommandPalette({
  query,
  items,
  onQueryChange,
  onSelect,
  onClose,
  services,
}: CommandPaletteProps) {
  return (
    <Modal title="搜索与命令" onClose={onClose}>
      <div className="palette-input">
        <Search size={19} />
        <input
          autoFocus
          placeholder="搜索页面、任务，或输入 /message status…"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </div>
      {services && <CommandConsole services={services} query={query} onQueryChange={onQueryChange} />}
      {!query.trim().startsWith('/') && <div className="search-results">
        {items.map((item) => (
          <button key={item.id} onClick={() => onSelect(item)}>
            <span>{item.title}</span>
            <small>{item.kind}</small>
            <ArrowRight size={14} />
          </button>
        ))}
        {items.length === 0 && <p className="muted">{services ? '页面搜索无匹配；可使用上方业务指令' : '没有找到匹配的内容'}</p>}
      </div>}
    </Modal>
  )
}
