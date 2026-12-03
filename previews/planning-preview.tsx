// 隔离预览：仅修改 React 内存状态，不连接引擎、不保存用户数据。
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TasksPage, ReviewPage } from '../src/features/planning/Planning'
import { initialData } from '../src/model/index'
import '../src/styles/global.css'

function Preview() {
  const [data, setData] = useState(() => initialData('D:\\布局预览'))
  const [review, setReview] = useState(false)
  const [notice, setNotice] = useState('')
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <nav style={{ display: 'flex', gap: 10, padding: 8 }}>
      <button onClick={() => setReview(false)}>任务页预览</button>
      <button onClick={() => setReview(true)}>复盘页预览</button>
      <button onClick={() => document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'}>预览主题</button>
    </nav>
    <main className="main-area planning-main" style={{ flex: 1 }}>
      {review ? <ReviewPage data={data} update={setData} report={setNotice} /> : <TasksPage data={data} update={setData} report={setNotice} />}
    </main>
    {notice && <div role="status" className="toast">{notice}</div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
