/// <reference types="vite/client" />
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Topbar } from '../src/app/layout/Topbar'
import { SceneSwitcher } from '../src/app/layout/SceneSwitcher'
import { Sidebar } from '../src/app/layout/Sidebar'
import { BrainWorkbench } from '../src/features/mission/BrainWorkbench'
import { WorkConversation } from '../src/features/mission/WorkConversation'
import { MemoryTrackingProvider } from './MemoryTrackingProvider'
import { initialData, type EngineStatus } from '../src/model/index'
import '../src/styles/global.css'
import '../src/app/layout/sidebar.css'

// 虚构内存样例，不调用真实引擎，不保存个人工作台。
const initial = initialData('D:\\统一布局预览')
initial.sceneId = 'learning'
initial.missions = [
  { id: 'research', requestId: 'r1', sessionId: 'learning-session', title: '研究一份资料并形成总结 · 虚构运行样例', goal: '验证共享会话和目录', sceneId: 'learning', directory: initial.scenes[1].directory, mode: 'learning', status: 'running', createdAt: '', updatedAt: '' },
  { id: 'queue', requestId: 'r2', sessionId: 'queued-session', title: '排队目标 · 不算正在执行', goal: '', sceneId: 'daily', directory: initial.scenes[0].directory, mode: 'auto', status: 'queued', createdAt: '', updatedAt: '' },
  { id: 'verify', requestId: 'r3', sessionId: 'verify-session', title: '等待产物核验', goal: '', sceneId: 'learning', directory: initial.scenes[1].directory, mode: 'auto', status: 'verify', createdAt: '', updatedAt: '' },
]
initial.tasks = [{ id: 'task-active', title: '正在处理的普通任务', detail: '普通任务没有虚构会话关系', sceneId: 'learning', status: 'doing', createdAt: '', updatedAt: '' }, { id: 'task-todo', title: '待开始任务', detail: '', sceneId: 'daily', status: 'todo', createdAt: '', updatedAt: '' }]
const engine: EngineStatus = { status: 'running', connected: true, generation: 1 }
function Preview() {
  const [data, setData] = useState(initial)
  const [view, setView] = useState<'chat' | 'brain'>('chat')
  const [sessionId, setSessionId] = useState('learning-session')
  const [menu, setMenu] = useState(false)
  const [message, setMessage] = useState('虚构内存验收 · 原生DSH在浏览器中显示占位')
  const scene = data.scenes.find(value => value.id === data.sceneId)!
  const sessions = [{ sessionId: 'learning-session', running: data.missions[0].status === 'running', cwd: data.scenes[1].directory, projections: { values: { title: '研究会话 · 很长的会话名称用于布局和目录身份验收' } } }, { sessionId: 'daily-session', running: false, cwd: data.scenes[0].directory, projections: { values: { title: '日常会话' } } }]
  const sessionSnapshot = { loaded: true, syncing: false, lastSync: Date.now(), generation: 1 }
  useEffect(() => { document.documentElement.dataset.theme = data.theme }, [data.theme])
  return <MemoryTrackingProvider data={data} update={change => setData(change)}><div className="desktop icon-navigation inspector-hidden">
    <Sidebar data={data} boot={{root:initial.portableRoot,dataDir:'内存夹具',workspaceDir:'内存夹具',engineHome:'',version:'0.1.1',state:null,revision:0,engine}} page={view === 'chat' ? 'chat' : 'neural'} onNavigate={page => { if(page === 'chat') setView('chat'); else if(page === 'neural') setView('brain'); else setMessage(`示例导航 ${page}`) }} onReorder={navigationOrder => setData(value => ({...value,navigationOrder}))} workingPages={sessions.some(item => item.running) ? ['chat'] : []} />
    <Topbar data={data} page={view === 'chat' ? 'chat' : 'neural'} theme={data.theme} onToggleTheme={() => setData(value => ({...value,theme:value.theme==='dark'?'light':'dark'}))} sceneSwitcher={<SceneSwitcher scenes={data.scenes} scene={scene} open={menu} onToggle={() => setMenu(value => !value)} onClose={() => setMenu(false)} onSelect={sceneId => setData(value => ({ ...value, sceneId }))} onCreate={() => setMessage('示例不创建目录')} />}
      notificationControl={<button className="icon-button" aria-label="通知">◌</button>} onOpenPalette={() => setMessage('示例搜索')} onRefreshView={() => setMessage('示例刷新')} onNavigate={(page,id) => setMessage(`打开 ${page} ${id || ''}`)} />
    <main className={`main-area ${view === 'chat' ? 'conversation-main' : 'control-main'}`}>
      {view === 'chat' ? <WorkConversation data={data} scene={scene} engine={engine} sessions={sessions} sessionSnapshot={sessionSnapshot} sessionId={sessionId} onSessionChange={setSessionId} report={setMessage} onOpen={(page,id) => setMessage(`打开 ${page} ${id || ''}`)} fullPage /> : <BrainWorkbench data={data} scene={scene} engine={engine} sessions={sessions} sessionSnapshot={sessionSnapshot} initialSessionId={sessionId} onSessionChange={setSessionId} report={setMessage} onOpen={(page,id) => setMessage(`打开 ${page} ${id || ''}`)} update={change => setData(change)} />}
    </main>
    <footer style={{gridRow:4,gridColumn:'1/-1',fontSize:11,padding:'5px 12px',color:'var(--muted)',display:'flex',justifyContent:'space-between'}} role="status"><span>{message}</span><button aria-label="结束样例工作" onClick={() => setData(value => ({ ...value, missions: value.missions.map(item => item.id === 'research' ? { ...item, status: 'verify' } : item), tasks: value.tasks.map(item => ({ ...item, status: 'done' })) }))}>结束样例</button></footer>
  </div></MemoryTrackingProvider>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Preview />)
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount())
