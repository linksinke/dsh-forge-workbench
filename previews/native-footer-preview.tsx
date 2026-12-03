/// <reference types="vite/client" />
// 仅模拟原生命令与独立网页层，不访问B站、引擎、账户或用户数据。
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { initialData } from '../src/model/index'
import type { StatusPanel } from '../src/lib/statusbar-model'
import type { StatusBarProps } from '../src/app/layout/StatusBar'
import '../src/styles/global.css'
import '../src/app/layout/sidebar.css'
import '../src/features/learning/learning.css'

const views = new Map<string, HTMLDivElement>()
const counts = { siteVisible: 0, siteHidden: 0, engineVisible: 0, engineHidden: 0, navigations: 0, reloads: 0 }
const navigationIds = new Set<string>()
let changed = () => {}
let callbackId = 0
Object.assign(window, {
  isTauri: true,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => ++callbackId,
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command.startsWith('plugin:event|')) return 1
      if (command === 'account_balance') return { provider: 'DeepSeek', source: 'direct', status: 'ready', available: true, checkedAt: Date.now(), balances: [{ currency: 'CNY', total: '12.34', granted: '0.00', toppedUp: '12.34' }] }
      if (!['learning_browser_sync', 'engine_ui_sync'].includes(command)) throw Error('样例不支持此命令')
      const request = args.request as { visible: boolean; bounds?: { x: number; y: number; width: number; height: number }; navigation?: { id: string }; reload?: boolean }
      const site = command === 'learning_browser_sync'
      counts[site ? request.visible ? 'siteVisible' : 'siteHidden' : request.visible ? 'engineVisible' : 'engineHidden']++
      if (request.visible && request.navigation && !navigationIds.has(request.navigation.id)) { navigationIds.add(request.navigation.id); counts.navigations++ }
      if (request.reload) counts.reloads++
      let view = views.get(command)
      if (!view) {
        view = document.createElement('div')
        view.setAttribute('aria-label', site ? '官网网页模拟层' : '官方对话模拟层')
        view.style.cssText = 'position:fixed;z-index:1000;overflow:auto;color:#e5edff;padding:22px;background:' + (site ? 'linear-gradient(145deg,#214e5e,#102238)' : '#192338')
        view.innerHTML = site ? '<h2>官网内容 · 本地模拟层</h2><p>真实 BilibiliSite 组件发出尺寸同步命令</p><div style="margin-top:22px;height:60%;background:#2c6476;border-radius:12px;padding:20px">视频 / 页面内容持续保留</div>' : '<h2>官方对话 · 本地模拟层</h2><p>真实 EngineChat 组件保持挂载</p>'
        document.body.append(view)
        views.set(command, view)
      }
      view.style.display = request.visible ? 'block' : 'none'
      if (request.bounds) for (const [key, value] of Object.entries(request.bounds)) view.style.setProperty(key === 'x' ? 'left' : key === 'y' ? 'top' : key, value + 'px')
      changed()
      return { visible: request.visible, generation: 1 }
    },
  },
})
const [{ StatusBar }, { BilibiliSite }, { EngineChat, EngineUiBlockedContext }] = await Promise.all([
  import('../src/app/layout/StatusBar'), import('../src/features/learning/BilibiliSite'), import('../src/features/chat/EngineChat'),
])
const data = initialData('D:/底栏占位样例')
const engine = { status: 'running' as const, connected: true, generation: 1 }
const navigation = { id: 'fixture-navigation-once', action: 'navigate' as const, url: 'https://www.bilibili.com/' }
const noAction = () => {}
const fixedProps: Omit<StatusBarProps, 'panel' | 'onPanelChange'> = {
  data, engine, sessions: [], sessionSnapshot: { loaded: true, syncing: false, lastSync: Date.now(), generation: 1 }, saveStatus: '已保存到本机', savePhase: 'saved', saveError: '', paths: { root: 'D:/样例', dataDir: 'D:/样例/data' }, runtime: { preview: false, stale: false, error: '', uptimeSeconds: 100, snapshot: undefined, refresh: noAction },
  showInspectorToggle: false, inspectorOpen: false, onToggleInspector: noAction, notificationsOpen: false, onNotifications: noAction, onOpenSession: noAction, onShowBrain: noAction, onShowSettings: noAction, onOpenNotification: noAction, onRetrySave: noAction, onExportRecovery: noAction, onOpenDataDirectory: noAction, onRefresh: noAction,
}
function Preview() {
  const [panel, setPanel] = useState<StatusPanel | null>(null)
  const [, render] = useState(0)
  useEffect(() => { changed = () => render(value => value + 1); return () => { changed = () => {} } }, [])
  return <EngineUiBlockedContext.Provider value={false}><div className="desktop icon-navigation inspector-hidden">
    <header style={{ gridColumn: '1/-1', padding: 12 }}>独立验证夹具 · 模拟原生命令与网页层，无真实网络或工作台数据</header>
    <nav style={{ gridRow: 2, gridColumn: '1/-1', padding: 12 }}><output aria-label="同步计数">{JSON.stringify(counts)}</output></nav>
    <main className="main-area learning-main"><div className="learning-workspace">
      <section className="learning-browser"><header className="learning-browser-toolbar">B站官网区域（模拟）</header><BilibiliSite navigation={navigation} onNavigate={noAction} /></section>
      <section className="learning-conversation"><header className="learning-panel-heading">学习对话（模拟）</header><EngineChat engine={engine} sessionId="fixture-session" /></section>
    </div></main>
    <StatusBar {...fixedProps} panel={panel} onPanelChange={setPanel} />
  </div></EngineUiBlockedContext.Provider>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Preview />)
if (import.meta.hot) import.meta.hot.dispose(() => { root.unmount(); for (const view of views.values()) view.remove() })
