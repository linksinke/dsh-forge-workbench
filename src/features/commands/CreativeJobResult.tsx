import { useEffect, useState } from 'react'
import { call } from '../../lib/native'

interface Job { id: string; state: string; stage: string; output?: string; reason?: string; review?: string }
const states: Record<string, string> = { accepted: '已受理', running: '生成中', verifying: '核验中', completed: '已生成，待审稿', cancelled: '已停止', timed_out: '已超时停止', failed: '失败', uncertain: '结果待核对' }
export function CreativeJobResult({ initial }: { initial: unknown }) {
  const [job, setJob] = useState(initial as Job)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const active = ['accepted', 'running', 'verifying'].includes(job.state)
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      if (!active) return
      void call<Job>('creative_command', { action: 'job', input: { job: job.id }, sceneId: '' })
        .then(value => { if (live) { setJob(value); setError('') } })
        .catch(() => { if (live) setError('进度暂未返回；可稍后刷新核对，不会重新生成。') })
    }, 1500)
    return () => { live = false; window.clearTimeout(timer) }
  }, [active, job])
  useEffect(() => {
    let live = true
    if (job.state === 'completed') void call<{ image: string }>('creative_command', { action: 'preview', input: { job: job.id }, sceneId: '' })
      .then(value => { if (live) setPreview(value.image) }).catch(() => { if (live) setError('预览未能读取或已被外部修改，请核对产物。') })
    return () => { live = false }
  }, [job.id, job.state])
  async function refresh(cancel = false) {
    setPending(true)
    try {
      const value = await call<Job>('creative_command', { action: cancel ? 'cancel' : 'job', input: { job: job.id }, sceneId: '' })
      setJob(value); setError('')
    } catch { setError('操作结果待核对，请稍后刷新。') }
    finally { setPending(false) }
  }
  return <div className="creative-job">
    <p>{states[job.state] || job.state} · {({ reserved: '等待启动', model: '建立模型', source: '保存源稿', render: '渲染预览', export: '导出 GLB', verify: '重开核验', verified: '产物已核验', stopped: '执行已结束' } as Record<string, string>)[job.stage] || job.stage}</p>
    <p>作业标识：<code>{job.id}</code></p>
    {preview && <img src={preview} alt="Blender 三维初稿预览，待人工审稿" style={{ width: '100%', maxHeight: 280, objectFit: 'contain' }} />}
    {job.output && <p title={job.output}>产物目录：{job.output}</p>}
    {job.reason && <p>原因：{job.reason}</p>}
    <div className="command-actions"><button className="button" disabled={pending} onClick={() => { void refresh() }}>刷新进度</button>{active && <button className="button" disabled={pending} onClick={() => { void refresh(true) }}>停止作业</button>}{job.output && <button className="button" onClick={() => { void call('open_path', { path: job.output }).catch(() => setError('目录未能打开，请核对产物位置。')) }}>打开产物目录</button>}</div>
    {error && <p role="alert">{error}</p>}
  </div>
}
