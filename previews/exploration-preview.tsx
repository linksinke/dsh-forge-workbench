/// <reference types="vite/client" />
// Isolated QA storage, distinct from product data. No model or native API calls.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ExplorationPage } from '../src/features/exploration/ExplorationPage'
import { prepareExplorationRun } from '../src/features/exploration/exploration'
import { collectReceipts, withMissionIdentities } from '../src/features/mission/agent-center'
import { hydrate, type AppData } from '../src/model/index'
import '../src/styles/global.css'
const key = 'dsh-frontier-isolated-qa-20261203'
function Fixture() {
  const [data, setData] = useState(() => hydrate(JSON.parse(localStorage.getItem(key) || 'null'), 'D:\\前沿探索隔离验收'))
  const [message, setMessage] = useState(''), [simulated, setSimulated] = useState(false)
  const change = (fn: (state: AppData) => AppData) => setData(state => {
    const next = withMissionIdentities(state, fn(state)); localStorage.setItem(key, JSON.stringify(next)); return next
  })
  const simulate = () => {
    if (!data.explorations?.length) { setMessage('先保存计划，再加载明确标注的虚构协作'); return }
    change(state => {
      const run = prepareExplorationRun(state, state.explorations![0].id, { mission: `qa-m-${state.explorations![0].id}`, session: `qa-main-${state.explorations![0].id}`, request: `qa-request-${state.explorations![0].id}` }, new Date().toISOString())
      const next = withMissionIdentities(state, { ...run.data, missions: run.data.missions.map(m => ({ ...m, status: 'running' })) })
      const sessions = [{ sessionId: run.mission.sessionId, running: true }, ...['scout','critic'].map(id => ({ sessionId: `${run.mission.sessionId}-${id}`, parentSessionId: run.mission.sessionId, origin: 'subagent', running: true }))]
      return collectReceipts(next, sessions, sessions.map(session => ({ sessionId: session.sessionId, events: [{ type: 'turn/start', seq: 1, time: Date.now(), data: {} }, { type: 'assistant/message', seq: 2, time: Date.now(), data: { message: { content: [{ type: 'text', text: '虚构进度：正在核对来源；不是实际研究结果。' }] } } }] })))
    }); setSimulated(true)
  }
  return <><header style={{ height: 48, display: 'flex', alignItems: 'center', padding: '0 16px', gap: 18, fontSize: 11, background: 'var(--panel)' }}><strong>前沿探索 · 隔离验收，不调用模型</strong><button onClick={simulate}>加载虚构协作</button><button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' }}>切换主题</button><output id="qa-message">{message}</output></header><div style={{ height: 'calc(100vh - 48px)' }}><ExplorationPage data={data} engine={{ status: simulated ? 'running' : 'preview', connected: simulated }} persist={async fn => change(fn)} update={change} report={setMessage} control={{ sessions: simulated ? [{sessionId:data.explorations?.[0]?.sessionId || 'qa-main',running:true},{sessionId:`${data.explorations?.[0]?.sessionId}-scout`,running:true},{sessionId:`${data.explorations?.[0]?.sessionId}-critic`,running:true}] : [], busy: false, resume: async () => {}, recheck: async () => {} }} onSession={id => setMessage(`打开会话 ${id}`)} onBrain={id => setMessage(`跟踪节点 ${id}`)}/></div></>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Fixture />)
import.meta.hot?.dispose(() => root.unmount())
