/**
 * 顶栏固定三组：AI 官网入口、场景切换、全局操作。
 */

import { Activity, FileText, Moon, RefreshCw, Search, Settings, Sun, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import type { AppData, Page, Theme } from '@/model'
import { aiSites, type AiSiteId } from '@/features/ai-sites/ai-sites'
import { workSummary } from '@/features/mission/brain-monitor'
import './workspace-bars.css'

interface TopbarProps {
  data: AppData
  sceneSwitcher: ReactNode
  notificationControl: ReactNode
  page: Page
  theme: Theme
  onOpenPalette: () => void
  onNavigate: (page: Page, entityId?: string) => void
  onToggleTheme: () => void
  onRefreshView?: () => void
  activeAiSite?: AiSiteId | null
  onOpenAiSite?: (site: AiSiteId) => void
}

export function Topbar({
  data,
  sceneSwitcher,
  notificationControl,
  page,
  theme,
  onOpenPalette,
  onNavigate,
  onToggleTheme,
  onRefreshView,
  activeAiSite,
  onOpenAiSite,
}: TopbarProps) {
  const { active, attention } = workSummary(data)
  const openWork = (item: (typeof active)[number] | undefined) => onNavigate(item?.kind === 'task' ? 'tasks' : 'home', item?.id)

  return (
    <header className="topbar">
      <div className="topbar-start">
      <div className="work-overview" aria-label="全部场景工作概况">
        <button aria-label={`进行中 ${active.length}`} onClick={() => openWork(active[0])} title={active[0] ? `进行中 ${active.length} · ${active[0].title}` : '进行中 0 · 当前没有执行中的目标或任务'}><Activity size={15} /><span>进行中</span><strong>{active.length}</strong></button>
        <button aria-label={`待处理 ${attention.length}`} onClick={() => openWork(attention[0])} disabled={!attention.length} title={attention[0] ? `待处理 ${attention.length} · ${attention[0].title}` : '待处理 0 · 当前没有需要处理的目标'}><TriangleAlert size={15} /><span>待处理</span><strong>{attention.length}</strong></button>
        <button onClick={() => onNavigate('documents')} title="打开文档工坊"><FileText size={15} /><span>文档</span><strong>{data.documents.length}</strong></button>
      </div>
      <nav className="ai-site-launchers" aria-label="AI官网入口">
        {aiSites.map(site => <button key={site.id} title={`打开 ${site.name} 官网`} aria-label={`打开${site.name}官网`} aria-pressed={activeAiSite === site.id} onClick={() => onOpenAiSite?.(site.id)}>
          <img src={site.icon} alt="" />
        </button>)}
      </nav>
      </div>
      <div className="topbar-scene">{sceneSwitcher}</div>
      <div className="top-actions">
        {onRefreshView && <button className="icon-button" onClick={onRefreshView}
          title="刷新当前视图数据" aria-label="刷新当前视图数据"><RefreshCw size={17} /></button>}
        <button
          className="icon-button"
          onClick={onOpenPalette}
          title="搜索与命令（Ctrl K）"
          aria-label="搜索与命令"
          aria-keyshortcuts="Control+k"
        >
          <Search size={17} />
        </button>
        <button
          className="icon-button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换白天海洋主题' : '切换夜晚星空主题'}
          aria-label={theme === 'dark' ? '切换白天海洋主题' : '切换夜晚星空主题'}
        >
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
        {notificationControl}
        <button
          className={`icon-button settings-trigger ${page === 'settings' ? 'active' : ''}`}
          onClick={() => onNavigate('settings')}
          title="设置"
          aria-label="设置"
          aria-current={page === 'settings' ? 'page' : undefined}
        >
          <Settings size={18} />
        </button>
      </div>
    </header>
  )
}
