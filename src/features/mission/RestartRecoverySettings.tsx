import { useState } from 'react'
import type { AppData } from '../../model'
import type { Persist } from './scene-sessions'
import { emptyRestartRecovery } from './restart-recovery'

export function RestartRecoverySettings({ data, persist, report }: { data: AppData; persist: Persist; report: (text: string) => void }) {
  const recovery = data.restartRecovery || emptyRestartRecovery(), [busy, setBusy] = useState(false)
  return <section className="settings-card"><header className="settings-card-head"><div><h2>退出后继续任务</h2><p>重新打开工作台后，核对原会话并续接未完成工作</p></div></header><div className="settings-card-body">
    <label><input type="checkbox" checked={recovery.enabled} disabled={busy} onChange={event => {
      const enabled = event.target.checked; setBusy(true)
      void persist(current => ({ ...current, restartRecovery: { ...(current.restartRecovery || emptyRestartRecovery()), enabled } })).catch(error => report(String(error))).finally(() => setBusy(false))
    }}/>自动恢复上次未完成的任务</label>
    <p className="muted">原会话仍在执行或排队时接回进度；确认中断后才继续。已完成、手动停止、等待你输入的任务保留原状态。恢复失败会保留原任务及请求标识。</p>
    <button disabled={!recovery.enabled || busy} onClick={() => window.dispatchEvent(new Event('forge:recovery-review'))}>重新核对恢复</button>
    {recovery.records.slice(-10).reverse().map(record => <p className="muted" key={record.messageId}><strong>{({ prepared: '待续接', resumed: '已续接', finished: '已核对', blocked: '需要处理' })[record.status]}</strong> · {record.note}</p>)}
    {!recovery.records.length && <p className="muted">尚无恢复记录。任务和自我研发均在原会话中继续。</p>}
  </div></section>
}
