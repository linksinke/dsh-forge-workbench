// 独立内存夹具：不读取、写入工作台任务，不连接原生引擎。
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MissionControl } from '../src/features/mission/MissionControl'
import { initialData, type Mission } from '../src/model/index'
import '../src/styles/global.css'

const initial = initialData('D:\\指挥台布局预览')
const sample: Mission = { id: 'preview-goal', sessionId: 'preview-session', requestId: 'preview-request', title: '布局检查目标', goal: '核对目标进展、协作会话和文件区域。此为虚构内存样例。', sceneId: 'daily', directory: initial.scenes[0].directory, mode: 'auto', status: 'queued', createdAt: '', updatedAt: '' }
function Preview() {
  const [data, setData] = useState(initial)
  const [notice, setNotice] = useState('')
  const control = {
    sessions: data.missions.length ? [{ sessionId: sample.sessionId, running: false, cwd: sample.directory }] : [],
    selected: data.missions[0]?.id || '', busy: false,
    select: () => {},
    launch: async (goal: string) => { setData(current => ({ ...current, missions: [{ ...sample, goal }] })) },
    resume: async () => {}, recheck: async () => {},
  }
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <div style={{ padding: 8, display: 'flex', gap: 14 }}><button onClick={() => setData({ ...initial, missions: [sample] })}>查看目标样例</button><button onClick={() => setData(initial)}>查看空状态</button></div>
    <div style={{ flex: 1, minHeight: 0 }}><MissionControl data={data} engine={{ status: 'preview' }} control={control} report={setNotice} go={page => setNotice(`前往页面：${page}`)} openSession={id => setNotice(`打开完整会话：${id}`)} onImport={() => {}} /></div>
    {notice && <div role="status" className="toast">{notice}</div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
