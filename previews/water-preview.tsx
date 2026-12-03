/// <reference types="vite/client" />
// Isolated synthetic UI fixture. No engine RPC, business storage or model invocation.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NeuralSpace } from '../src/features/mission/NeuralSpace'
import { initialData, type AppData } from '../src/model/index'
import '../src/styles/global.css'

const base = initialData('D:\\水域辉光内存预览')
function Preview() {
  const [working, setWorking] = useState(true), [online, setOnline] = useState(true), [stress, setStress] = useState(false)
  const [result, setResult] = useState(''), [running, setRunning] = useState(false)
  const sample = useRef(0)
  useEffect(() => () => { sample.current++ }, [])
  const data: AppData = { ...base, tasks: working ? Array.from({ length: stress ? 180 : 4 }, (_, i) => ({ id: `water-${i}`, title: `水域任务${i + 1}`, sceneId: base.scenes[i % 4].id, detail: '虚构显示夹具', status: 'doing', createdAt: '', updatedAt: '' })) : [] }
  const sweep = async () => {
    const host = document.querySelector<HTMLElement>('.neural-spatial')
    if (!host || running) return
    const token = ++sample.current, rect = host.getBoundingClientRect()
    setRunning(true); setResult('正在采样：合成无按键PointerEvent，业务数据不变')
    const gaps: number[] = [], samples: unknown[] = [], longTasks: number[] = []
    const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(item => item.duration)))
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) observer.observe({ type: 'longtask' })
    const beforeCamera = host.dataset.camera, start = performance.now()
    let last = 0
    await new Promise<void>(resolve => {
      const frame = (time: number) => {
        if (sample.current !== token) { resolve(); return }
        if (last) gaps.push(time - last)
        last = time
        const elapsed = time - start
        if (elapsed < 3200) host.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 0, clientX: rect.left + rect.width * (elapsed < 1600 ? .88 : .12), clientY: rect.top + rect.height * .3 }))
        else host.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', buttons: 0 }))
        if (!samples.length || elapsed > samples.length * 900) samples.push({ ms: Math.round(elapsed), sway: host.dataset.sway, water: host.dataset.water })
        if (elapsed < 5200) requestAnimationFrame(frame)
        else resolve()
      }
      requestAnimationFrame(frame)
    })
    observer.disconnect()
    if (sample.current !== token) return
    const sorted = [...gaps].sort((a, b) => a - b)
    setResult(JSON.stringify({ syntheticPointer: true, buttons: 0, samples, cameraUnchanged: beforeCamera === host.dataset.camera, p95PageFrameGap: +(sorted[Math.floor(sorted.length * .95)] || 0).toFixed(2), maxPageFrameGap: +(sorted.at(-1) || 0).toFixed(2), longTasks, ...host.dataset }))
    setRunning(false)
  }
  return <><header style={{ minHeight: 52, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 15, padding: '8px 16px', background: 'var(--panel)', fontSize: 12 }}><strong>水域与外围辉光 · 虚构内存验收</strong><button disabled={running} onClick={sweep}>无按键水流采样</button><button disabled={running} onClick={() => setWorking(v => !v)}>{working ? '仅激活中枢' : '启动样例工作'}</button><button disabled={running} onClick={() => setOnline(v => !v)}>{online ? '断开样例引擎' : '连接样例引擎'}</button><button disabled={running} onClick={() => setStress(v => !v)}>{stress ? '普通节点' : '160节点压力'}</button><button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' }}>切换主题</button></header><main style={{ height: 'calc(100vh - 52px)' }}><NeuralSpace data={data} sessions={[]} engine={{ status: online ? 'running' : 'stopped', connected: online }} onOpen={() => {}} onSession={() => {}} /></main>{result && <output id="water-metrics" style={{ position: 'fixed', right: 15, bottom: 10, maxWidth: 620, maxHeight: 110, overflow: 'auto', background: 'var(--panel)', color: 'var(--text)', fontSize: 10, padding: 8, zIndex: 15 }}>{result}</output>}</>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Preview />)
import.meta.hot?.dispose(() => root.unmount())
