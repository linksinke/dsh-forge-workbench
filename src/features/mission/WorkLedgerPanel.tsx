import { useState } from 'react'
import type { AppData, EngineStatus } from '@/model'
import { native } from '@/lib/native'
import { useTracking } from './WorkTracking'
import { emptyLedger, messagePhases, resolveIssue } from './work-ledger'
import './work-ledger.css'

const endReasons: Record<string, string> = { completed: '正常结束', aborted: '已停止', error: '异常结束' }

export function WorkLedgerPanel({ data, sessionId, engine, report }: { data: AppData; sessionId: string; engine: EngineStatus; report: (message: string) => void }) {
  const tracking = useTracking()
  const [busy, setBusy] = useState('')
  const [limit, setLimit] = useState(30)
  const ledger = data.workLedger || emptyLedger()
  const messages = ledger.messages.filter(m => m.sessionId === sessionId).slice().reverse()
  const issues = ledger.issues.filter(i => messages.some(m => m.id === i.messageId))
  const observation = ledger.observations.find(o => o.sessionId === sessionId)
  const save = async (id: string, change: (state: AppData) => AppData) => {
    setBusy(id)
    try { await tracking.persist(change); return true }
    catch (e) { report(String(e)); return false }
    finally { setBusy('') }
  }
  return <section className="work-ledger" aria-label="消息与问题追踪">
    <header><strong>消息与问题</strong><span>{messages.length} 条输入 · {issues.filter(i => i.state === 'open').length} 项待解决</span></header>
    <p className="ledger-caption">本轮结束后，问题继续保留；核对答复或产物后再标记解决。</p>
    {observation?.error && <p className="ledger-warning" role="status">核对暂未完成：{observation.error}</p>}
    {observation?.partial && <p className="ledger-caption">仅核对最近历史窗口；未出现的记录保留原状态。</p>}
    {ledger.messages.length >= 2000 && <p className="ledger-warning">本地消息账已满，请先导出快照并整理归档。</p>}
    {!sessionId ? <p className="ledger-empty">选择会话后查看输入与待解决问题。</p> : !messages.length ? <p className="ledger-empty">暂无已记录输入。工作台输入发送前保存，官方对话输入在引擎受理后核对。</p> : messages.slice(0, limit).map(message => {
      const pending = issues.filter(i => i.messageId === message.id)
      const waiting = ['saved', 'uncertain', 'accepted', 'entered'].includes(message.phase) && Date.now() - Date.parse(message.updatedAt) > 120000
      return <details className="ledger-message" key={message.id}>
        <summary><span className={`ledger-phase ${message.phase}`}>{messagePhases[message.phase]}</span><strong title={message.text}>{message.text || '继续上轮工作'}</strong><small>{pending.filter(i => i.state === 'open').length} 项待解决</small></summary>
        <div className="ledger-message-body"><p className="ledger-text">{message.text || '空输入继续上轮工作'}</p>
          <p className="ledger-caption">{message.source === 'workbench' ? '工作台发送前保存' : '官方会话事件核对'} · {new Date(message.createdAt).toLocaleString()}<br />请求 {message.requestId}{message.entrySeq !== undefined ? ` · 输入事件 #${message.entrySeq}` : ''}{message.endSeq !== undefined ? ` · 结束事件 #${message.endSeq}（${endReasons[message.endReason || ''] || '原因待核对'}）` : ''}{message.answerSeq !== undefined ? ` · 答复事件 #${message.answerSeq}` : ''}</p>
          {waiting && <p className="ledger-warning">这条输入仍待推进或核对，请查看原会话。等待时间不能证明执行失败。</p>}
          {message.error && <p className="ledger-warning">{message.error}</p>}
          {message.delivery && ['saved', 'uncertain'].includes(message.phase) && <button disabled={!!busy || !native || engine.status !== 'running' || engine.connected === false} onClick={() => {
            setBusy(message.id)
            void tracking.send(message).catch(e => report(String(e))).finally(() => setBusy(''))
          }}>{busy === message.id ? '核对中…' : '按原请求重试投递'}</button>}
          <ul className="ledger-issues">{pending.map(issue => <li key={issue.id}><div><span>{issue.state === 'done' ? '已解决' : '待解决'}</span><strong>{issue.title}</strong></div>
            {issue.state === 'done' ? <><p className="ledger-caption">证据：{issue.evidence}</p><button disabled={!!busy} onClick={() => { void save(issue.id, state => ({ ...state, workLedger: { ...(state.workLedger || emptyLedger()), issues: (state.workLedger?.issues || []).map(i => i.id === issue.id ? { ...i, state: 'open', updatedAt: new Date().toISOString() } : i) } })) }}>重新打开</button></> : <form onSubmit={event => {
              event.preventDefault()
              const form = event.currentTarget, evidence = String(new FormData(form).get('evidence') || '')
              void save(issue.id, state => resolveIssue(state, issue.id, evidence)).then(ok => { if (ok) form.reset() })
            }}><input name="evidence" aria-label={`解决证据：${issue.title}`} placeholder="答复事件、文件路径或核对说明" required maxLength={2000} /><button disabled={!!busy}>确认解决</button></form>}
          </li>)}</ul>
          <form className="ledger-add-issues" onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget, titles = String(new FormData(form).get('titles') || '').split('\n').map(s => s.trim()).filter(Boolean)
            if (!titles.length) return
            const at = new Date().toISOString()
            const added = titles.map(title => ({ id: crypto.randomUUID(), messageId: message.id, title, state: 'open' as const, evidence: '', updatedAt: at }))
            void save(message.id, state => ({ ...state, workLedger: { ...(state.workLedger || emptyLedger()), issues: [...(state.workLedger?.issues || []), ...added] } })).then(ok => { if (ok) form.reset() })
          }}><textarea name="titles" aria-label="拆分待解决问题" placeholder="补充或拆分问题，每行一项" maxLength={4000} required rows={2} /><button disabled={!!busy}>加入问题账</button></form>
        </div>
      </details>
    })}
    {messages.length > limit && <button onClick={() => setLimit(v => v + 30)}>显示更早的记录</button>}
  </section>
}
