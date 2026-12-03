/// <reference types="vite/client" />
// 独立内存样例：不读写用户工作台，不模拟原生官网播放或真实DSH连接。
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LearningPage, type LearningControl } from '../src/features/learning/Learning'
import { initialData } from '../src/model/index'
import '../src/styles/global.css'

const initial = initialData('D:\\学习布局预览')
initial.learning = [{ id: 'preview-course', title: 'Agent 工作台学习 · 虚构记录', url: 'https://www.bilibili.com/video/BV1ys19zRETg/', notes: [{ id: 'preview-note', timestamp: '12:30', body: '保留来源，观察工具结果。虚构验收样例。', createdAt: '' }], summary: '', createdAt: '2026-12-02T00:00:00Z' }]
function Preview() {
  const [data, setData] = useState(initial)
  const [notice, setNotice] = useState('')
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 2500); return () => clearTimeout(timer) }, [notice])
  const control = { sessions: [], busy: false, resume: async () => {} } satisfies LearningControl
  return <div style={{height:'100vh',display:'flex',flexDirection:'column'}}><LearningPage data={data} update={change => setData(change)} persist={async change => { setData(change) }} engine={{status:'preview'}} control={control} report={setNotice}/>{notice && <div className="toast" role="status">{notice}</div>}</div>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Preview />)
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount())
