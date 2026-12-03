// 独立内存夹具，所有会话、通知和指标为布局样例；不连接引擎或写入工作台。
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StatusBar } from '../src/app/layout/StatusBar'
import { NotificationCenter } from '../src/features/notifications/NotificationCenter'
import { initialData } from '../src/model/index'
import type { StatusPanel } from '../src/lib/statusbar-model'
import type { BalanceApi } from '../src/lib/account-balance-model'
import '../src/styles/global.css'

const initial = initialData('D:\\底栏布局样例')
initial.tasks = [{ id: 'sample-task', title: '布局样例任务', detail: '', sceneId: 'daily', status: 'todo', createdAt: '', updatedAt: '' }]
initial.notifications = [{ id: 'sample-notice', kind: 'task', entityId: 'sample-task', sceneId: 'daily', event: 'todo', title: '样例未读通知', detail: '此为内存布局检查，不代表真实工作数据。', level: 'info', createdAt: new Date().toISOString(), read: false }]
function Preview() {
  const [data, setData] = useState(initial)
  const [state, setState] = useState('normal')
  const [panel, setPanel] = useState<StatusPanel | null>(null)
  const [notifications, setNotifications] = useState(false)
  const [origin, setOrigin] = useState<'header' | 'footer'>('header')
  const [inspector, setInspector] = useState(true)
  const [notice, setNotice] = useState('')
  const balanceApi = useMemo<BalanceApi>(() => ({ available: true, read: async () => state === 'balance-error'
    ? { provider: 'DeepSeek', source: 'direct', status: 'error', code: 'network', message: '样例：余额查询连接失败' }
    : state === 'balance-missing' ? { provider: 'DeepSeek', source: 'direct', status: 'not-configured', code: 'not-configured', message: '样例：当前引擎未配置 DEEPSEEK_API_KEY' }
    : { provider: 'DeepSeek', source: 'direct', status: 'ready', available: state !== 'balance-zero', checkedAt: Date.now(), balances: [{ currency: 'CNY', total: state === 'balance-low' ? '0.25' : state === 'balance-zero' ? '0.00' : '12.3456', granted: '0.00', toppedUp: state === 'balance-low' ? '0.25' : state === 'balance-zero' ? '0.00' : '12.3456' }] } }), [state])
  const toggleNotices = (from: 'header' | 'footer') => { setNotifications(value => origin === from ? !value : true); setOrigin(from); setPanel(null) }
  const complete = () => setData(current => ({ ...current, notifications: [{ ...initial.notifications[0], id: `completion-${Date.now()}`, event: 'done', title: '样例任务已完成', level: 'success', read: false }, ...current.notifications] }))
  return <div className="desktop icon-navigation inspector-hidden">
    <header style={{ gridColumn: '1/-1', display: 'flex', alignItems: 'center', gap: 12, padding: '0 14px' }}><span>独立布局样例 · 虚构内存数据</span><select aria-label="样例状态" value={state} onChange={event => setState(event.target.value)}><option value="normal">正常数据</option><option value="unknown">尚未同步</option><option value="error">连接异常</option><option value="save-error">保存失败</option><option value="saving">正在保存</option><option value="missing">指标缺失</option><option value="balance-low">低余额样例</option><option value="balance-zero">零余额样例</option><option value="balance-error">余额查询失败</option><option value="balance-missing">未配置密钥</option></select><button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' }}>切换主题</button><button onClick={complete}>模拟任务完成</button><NotificationCenter data={data} open={notifications} placement={origin} onToggle={() => toggleNotices('header')} onClose={() => setNotifications(false)} onRead={id => setData(current => ({ ...current, notifications: current.notifications.map(item => !id || item.id === id ? { ...item, read: true } : item) }))} onOpen={item => setNotice(`打开样例通知：${item.title}`)} /></header>
    <main style={{ gridColumn: '1/-1', minHeight: 0, overflow: 'auto', padding: 30 }}><h1>全局底栏 · 真实组件检查</h1><p>正文独立滚动；底栏固定32px，数据不保存到工作台。</p><div style={{ height: 900, paddingTop: 30 }}>{notice}</div></main>
    <StatusBar balanceApi={balanceApi} data={data} engine={{ status: state === 'error' ? 'error' : 'running', connected: state !== 'error', generation: 1, version: '样例版本', lastError: state === 'error' ? '样例：事件流已断开' : undefined }} sessions={state === 'unknown' ? [] : [{ sessionId: 'sample-a', running: true, cwd: initial.scenes[0].directory, projections: { values: { title: '样例运行会话' } } }, { sessionId: 'sample-b', running: false, cwd: initial.scenes[1].directory }]} sessionSnapshot={{ loaded: state !== 'unknown', syncing: false, lastSync: Date.now(), generation: 1 }} saveStatus={state === 'save-error' ? '保存失败' : state === 'saving' ? '正在保存' : '已保存到本机'} savePhase={state === 'save-error' ? 'error' : state === 'saving' ? 'saving' : 'saved'} saveError={state === 'save-error' ? '样例：文件被其他程序修改，当前编辑保留。' : ''} paths={{ root: initial.portableRoot, dataDir: `${initial.portableRoot}\\data` }} runtime={{ snapshot: state === 'missing' ? undefined : { sampledAt: Date.now(), uptimeSeconds: 90061, supported: true, scope: '布局样例进程树（虚构）', cpuPercent: 12.4, memoryBytes: 520 * 1024 ** 2, totalMemoryBytes: 16 * 1024 ** 3, logicalCpuCount: 8, processCount: 8, sampledProcessCount: 7, partial: true, warning: '样例：有1个受限进程未计入' }, stale: false, error: '', uptimeSeconds: state === 'missing' ? null : 90061, preview: false, refresh: () => setNotice('样例重新采样') }} panel={panel} onPanelChange={next => { setPanel(next); if (next) setNotifications(false) }} showInspectorToggle inspectorOpen={inspector} onToggleInspector={() => setInspector(value => !value)} notificationsOpen={notifications && origin === 'footer'} onNotifications={() => toggleNotices('footer')} onOpenSession={id => { setPanel(null); setNotice(`打开样例会话：${id}`) }} onShowBrain={() => setNotice('进入大脑盯盘')} onShowSettings={() => setNotice('进入引擎设置')} onOpenNotification={item => setNotice(`定位样例任务：${item.entityId}`)} onRetrySave={() => { setState('normal'); setNotice('样例保存重试') }} onExportRecovery={() => setNotice('样例恢复导出，不写文件')} onOpenDataDirectory={() => setNotice('样例数据目录，不打开系统窗口')} onRefresh={() => setNotice('样例数据重新读取')} />
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
