/// <reference types="vite/client" />
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { OperationsPage } from '../src/features/operations/Operations'
import { WechatWatchProvider } from '../src/features/operations/WechatWatch'
import { MessageCenterCollector } from '../src/features/operations/MessageCenterCollector'
import { hydrate, type AppData } from '../src/model/index'
import '../src/styles/global.css'
const key = 'dsh-message-center-isolated-qa-20261203'
function Fixture() {
  const [data,setData] = useState(() => hydrate(JSON.parse(localStorage.getItem(key) || 'null'),'D:\\消息分析隔离验收'))
  const [notice,setNotice] = useState('')
  const update = (fn: (s: AppData) => AppData) => setData(current => {
    const next = fn(current)
    if (next !== current) localStorage.setItem(key,JSON.stringify(next))
    return next
  })
  return <WechatWatchProvider root="D:\消息分析隔离验收"><MessageCenterCollector data={data} update={update} report={setNotice}/><header style={{height:42,display:'flex',alignItems:'center',gap:16,padding:'0 16px',fontSize:11}}><strong>消息分析 · 隔离验收 · 不调用模型</strong><button onClick={() => update(s => ({...s,theme:s.theme === 'light' ? 'dark' : 'light'}))}>切换主题</button><output>{notice}</output><span>{data.operations.messageCenter?.entries.length || 0}条收录</span></header><div style={{height:'calc(100vh - 42px)'}} data-theme={data.theme}><OperationsPage data={data} update={update} report={setNotice}/></div></WechatWatchProvider>
}
const root=createRoot(document.getElementById('root')!)
root.render(<Fixture/>)
import.meta.hot?.dispose(()=>root.unmount())
