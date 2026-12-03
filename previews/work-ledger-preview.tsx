/// <reference types="vite/client" />
// Synthetic, memory-only UI evidence; no engine, localStorage, or customer content.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { initialData, type AppData } from '../src/model/index'
import { WorkConversation } from '../src/features/mission/WorkConversation'
import { observeLedger, prepareMessage, messageKey, type LedgerMessage } from '../src/features/mission/work-ledger'
import { MemoryTrackingProvider } from './MemoryTrackingProvider'
import '../src/styles/global.css'

const at = new Date().toISOString()
function fixture() {
  let data = initialData('D:\\消息账内存夹具')
  data.sceneSessions = [{ id: 's', sessionId: 's', root: data.portableRoot, sceneId: 'daily', sceneDirectory: data.scenes[0].directory, directory: data.scenes[0].directory, workspaceId: 'workspace-fixture', canonicalDirectory: data.scenes[0].directory, status: 'verified' }]
  const message = (requestId: string, text: string): LedgerMessage => ({ id: messageKey('s', requestId), sessionId: 's', requestId, sceneId: 'daily', text, source: 'workbench', phase: 'saved', createdAt: at, updatedAt: at, delivery: { method: 'session/prompt', args: { request: { sessionId: 's', requestId, mode: 'queue', content: [{ type: 'text', text }] } } } })
  data = prepareMessage(data, message('r1', '先整理研究资料，再核对报告内容，最后说明尚未解决的问题。' + '很长的文件名用于验证超出列宽时省略显示'.repeat(12)))
  data = prepareMessage(data, message('r2', '第二条独立输入：帮我核对引用来源'))
  data = observeLedger(data, [{ sessionId: 's', sceneId: 'daily', partial: true, queue: [{ rpcId: 'r2' }], events: [{ type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } }, { type: 'user/message', seq: 2, time: Date.now(), data: { source: { kind: 'user', rpcId: 'r1' }, content: [] } }, { type: 'assistant/message', seq: 3, time: Date.now(), data: { turn: 1, message: { content: [] } } }, { type: 'turn/end', seq: 4, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } }] }], at)
  return data
}
function Preview() {
  const [data, setData] = useState(fixture), [sessionId, setSessionId] = useState('s'), [full, setFull] = useState(false), [notice, setNotice] = useState('虚构内存样例 · 不写业务数据')
  const update = (change: (s: AppData) => AppData) => setData(change)
  const sessions = [{ sessionId: 's', cwd: data.scenes[0].directory, running: false }, { sessionId: 'legacy', cwd: 'F:\\旧客户项目', running: false }]
  return <MemoryTrackingProvider data={data} update={update}><div style={{ height: '100vh', display: 'flex', flexDirection: 'column', color: 'var(--text)', background: 'var(--base)' }}>
    <header style={{ padding: 12, display: 'flex', gap: 12, flexWrap: 'wrap', borderBottom: '1px solid var(--line)' }}><strong>场景绑定与消息问题账 · 虚构内存验收</strong><button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' }}>切换主题</button><button onClick={() => setFull(v => !v)}>切换完整对话布局</button><button onClick={() => setData(JSON.parse(JSON.stringify(data)))}>模拟快照重载</button><output>{notice}</output></header>
    <main style={{ minHeight: 0, flex: 1, width: 'min(900px, 100%)', margin: '0 auto', display: 'flex' }}><WorkConversation data={data} scene={data.scenes[0]} engine={{ status: 'preview' }} sessions={sessions} sessionId={sessionId} onSessionChange={setSessionId} report={setNotice} onOpen={() => {}} fullPage={full} monitorHeight={440} /></main>
  </div></MemoryTrackingProvider>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Preview />)
import.meta.hot?.dispose(() => root.unmount())
