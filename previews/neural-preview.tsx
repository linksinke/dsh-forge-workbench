/// <reference types="vite/client" />
// 仅供视觉验收的虚构夹具；不是产品入口，不保存到工作台数据。
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NeuralSpace } from '../src/features/mission/NeuralSpace'
import { initialData, type AppData } from '../src/model/index'
import type { NeuralSession } from '../src/features/mission/neural-graph'
import '../src/styles/global.css'

function fixture() {
  const data = initialData('D:\\神经图谱预览')
  const stamp = '2026-12-02T00:00:00Z'
  data.graph = { nodes: [{ id: 'plan', title: '研究路线', kind: 'input', detail: '示例：拆分研究问题。' }, { id: 'build', title: '界面实现', kind: 'agent', detail: '示例：形成前端组件。' }, { id: 'check', title: '验收回放', kind: 'review', detail: '示例：记录验证证据。' }], edges: [{ from: 'plan', to: 'build' }, { from: 'build', to: 'check' }] }
  data.missions = [
    { id: 'front', requestId: 'r-front', sessionId: 'front-session', title: '界面实现', goal: '示例：完成神经图谱界面。', sceneId: 'development', directory: data.scenes[3].directory, mode: 'auto', status: 'running', createdAt: stamp, updatedAt: stamp },
    { id: 'learn', requestId: 'r-learn', sessionId: 'learn-session', title: '研究路线', goal: '示例：整理课程知识。', sceneId: 'learning', directory: data.scenes[1].directory, mode: 'learning', status: 'running', createdAt: stamp, updatedAt: stamp },
    { id: 'write', requestId: 'r-write', sessionId: 'write-session', title: '方案撰写', goal: '示例：保存方案。', sceneId: 'writing', directory: data.scenes[2].directory, mode: 'creation', status: 'input', createdAt: stamp, updatedAt: stamp },
  ]
  data.tasks = ['读取资料', '形成提纲', '内容校对', '组件联动', '归档笔记', '整理附件', '结果复盘', '确认输出'].map((title, i) => ({ id: `task-${i}`, title, sceneId: data.scenes[i % 4].id, detail: '虚构视觉验收任务。', status: i % 3 === 0 ? 'doing' : i % 3 === 1 ? 'todo' : 'done', commandId: i === 3 ? 'build' : undefined, createdAt: stamp, updatedAt: stamp }))
  data.documents = ['研究方法', '界面记录', '交付方案', '知识索引', '验收清单', '今日笔记'].map((title, i) => ({ id: `doc-${i}`, title, sceneId: data.scenes[i % 4].id, body: i === 0 ? '参考 [[知识索引]]\nhttps://example.com/lesson' : '虚构视觉验收文档。', updatedAt: stamp }))
  data.learning = [{ id: 'course', title: '课程学习', url: 'https://example.com/lesson', notes: [], summary: '虚构预览资料', createdAt: stamp }]
  data.reviews = [{ id: 'review', title: '自我复盘', evidence: '示例验证记录', learned: '保留依据', next: '继续优化', createdAt: stamp }]
  const sessions: NeuralSession[] = [
    { sessionId: 'front-session', running: true, cwd: data.scenes[3].directory, projections: { values: { title: '前端执行' } } },
    { sessionId: 'front-child', parentSessionId: 'front-session', running: true, cwd: data.scenes[3].directory, projections: { values: { title: '组件检查' } } },
    { sessionId: 'learn-session', running: true, cwd: data.scenes[1].directory, projections: { values: { title: '学习会话' } } },
    { sessionId: 'write-session', running: false, cwd: data.scenes[2].directory, projections: { values: { title: '写作会话' } } },
  ]
  return { data, sessions }
}
const sample = fixture()
function Preview() {
  const [data, setData] = useState(sample.data)
  const [empty, setEmpty] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const [light, setLight] = useState(false)
  const [message, setMessage] = useState('')
  const [stress, setStress] = useState(false)
  const [metrics, setMetrics] = useState('')
  const [engineOn, setEngineOn] = useState(true)
  const measure = () => {
    setMetrics('采样中：可连续滚轮和拖动，持续 5 秒')
    const gaps: number[] = [], longTasks: number[] = []
    let previous = 0
    const start = performance.now()
    const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) longTasks.push(entry.duration) })
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) observer.observe({ type: 'longtask' })
    const frame = (now: number) => {
      if (previous) gaps.push(now - previous)
      previous = now
      if (now - start < 5000) { requestAnimationFrame(frame); return }
      observer.disconnect()
      const sorted = [...gaps].sort((a, b) => a - b)
      setMetrics(JSON.stringify({ sampleMs: Math.round(now - start), frames: gaps.length, p95FrameGapMs: +(sorted[Math.floor(sorted.length * .95)] || 0).toFixed(2), maxFrameGapMs: +(sorted.at(-1) || 0).toFixed(2), gapsOver50Ms: gaps.filter(gap => gap > 50).length, longTasks: longTasks.map(value => +value.toFixed(2)), visibility: document.visibilityState }))
    }
    requestAnimationFrame(frame)
  }
  const displayed = useMemo(() => stress ? { ...data, tasks: Array.from({ length: 180 }, (_, i) => ({ id: `stress-${i}`, title: `压力任务${i}`, detail: '仅开发内存夹具', sceneId: data.scenes[i % 4].id, status: i % 3 === 0 ? 'doing' as const : 'todo' as const, createdAt: '', updatedAt: '' })) } : data, [data, stress])
  return <><header style={{ minHeight: 58, padding: '10px 18px', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', background: 'var(--panel)', borderBottom: '1px solid var(--line)', fontSize: 12 }}><strong>神经图谱 · 开发预览</strong><span style={{ color: 'var(--muted)', marginRight: 'auto' }}>虚构夹具，不写入工作台</span><button onClick={() => setEmpty(value => !value)}>{empty ? '显示工作样例' : '空工作区'}</button><button onClick={() => setNarrow(value => !value)}>{narrow ? '完整宽度' : '模拟窄左栏'}</button><button onClick={() => setLight(value => { document.documentElement.dataset.theme = !value ? 'light' : 'dark'; return !value })}>{light ? '深色主题' : '浅色主题'}</button><button onClick={() => { setStress(value => !value); setEmpty(false) }}>{stress ? '普通样例' : '160节点压力'}</button><button onClick={measure}>采样5秒</button><button onClick={() => setEngineOn(value => !value)}>{engineOn ? '停止样例引擎' : '启动样例引擎'}</button></header><main style={{ height: 'calc(100vh - 58px)', width: narrow ? 470 : '100%', margin: 'auto' }}><NeuralSpace engine={{status:engineOn ? 'running' : 'stopped',connected:engineOn}} data={empty ? initialData('D:\\空白预览') : displayed} sessions={empty ? [] : sample.sessions} update={(change: (state: AppData) => AppData) => setData(change)} report={setMessage} onOpen={(page, id) => setMessage(`打开 ${page} ${id || ''}`)} onSession={id => setMessage(`打开会话 ${id}`)} /></main>{metrics && <output id="frame-metrics" style={{ position: 'fixed', right: 10, bottom: 0, background: '#171021', color: '#eee', padding: 5, fontSize: 10, pointerEvents: 'none', zIndex: 5 }}>{metrics}</output>}{message && <div className="toast" onClick={() => setMessage('')}>{message}</div>}</>
}
const previewRoot = createRoot(document.getElementById('root')!)
previewRoot.render(<Preview />)
import.meta.hot?.dispose(() => previewRoot.unmount())
