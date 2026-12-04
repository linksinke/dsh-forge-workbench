import { useRef, useState } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import { Button, Modal } from '@/components/ui'
import { call, native } from '@/lib/native'
import type { AppData } from '@/model'
import { centerOf } from '../mission/agent-center'
import { ConversationReporting } from '../mission/ConversationReporting'
import { addReport, emptyWorkReports, reportTitles, type ReportKind, type ReportRecord } from './work-reports'
import { FactoryPresetStatus } from '../engine-presets/FactoryPresetStatus'
import { exportWorkReport } from './report-export'
import '../mission/reporting.css'


/**
 * 渲染工作报告设置面板，提供日报、周报、月报的即时生成、历史查看与 Markdown 保存，以及对话上报规则管理。
 *
 * @param props.data 应用数据，包含工作报告状态、文档库与任务中心信息
 * @param props.update 同步更新应用数据（不落盘）
 * @param props.persist 持久化更新应用数据并等待写入完成
 * @param props.report 上报操作结果或错误提示文本
 * @param props.schedulerError 定时报告调度器的错误信息，存在时展示告警
 * @returns 报告生成、报告记录、对话上报三个设置分区及报告预览弹窗的 React 节点
 */
export function WorkReportSettings({ data, update, persist, report, schedulerError }: { data: AppData; update: (fn: (data: AppData) => AppData) => void; persist: (fn: (data: AppData) => AppData) => Promise<void>; report: (text: string) => void; schedulerError?: string }) {
  const state = data.workReports || emptyWorkReports(), center = centerOf(data)
  const [preview, setPreview] = useState(''), [busy, setBusy] = useState(false), lock = useRef(false)
  const run = async (action: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setBusy(true)
    try { await action() } catch (reason) { report(String(reason)) }
    finally { lock.current = false; setBusy(false) }
  }
  const saveFile = (record: ReportRecord) => run(async () => {
    const path = await exportWorkReport(data, record, { read: path => call('read_document', { path }), write: (path, content) => call('write_document', { path, content, expectedRevision: null }), persist })
    report(`报告已保存：${path}`)
  })
  return <>
    <section className="settings-card"><header className="settings-card-head"><FileText size={20}/><div><h2>工作日报、周报、月报</h2><p>依据实际任务、验收、已上报回执与文档生成独立版本</p></div></header><div className="settings-card-body">
      <FactoryPresetStatus data={data} report={report}/>
      <p className="muted">下方可立即生成当前周期的事实快照并保存在文档库。Harness 定时生成的 AI 报告在对应引擎会话和程序工作区的“工作报告”目录查看。</p>
      {(Object.keys(reportTitles) as ReportKind[]).map(kind => <div className="report-schedule" key={kind}>
        <span>{reportTitles[kind]}</span>
        <Button disabled={busy} onClick={() => { void run(async () => { await persist(source => addReport(source, kind, new Date().toISOString())); report(`${reportTitles[kind]}已生成，可在下方查看或保存文件`) }) }}>立即生成</Button>
      </div>)}
      {schedulerError && <p className="error-text" role="alert">{schedulerError}</p>}
    </div></section>
    <section className="settings-card"><header className="settings-card-head"><FileText size={20}/><div><h2>报告记录</h2><p>历史版本保留，生成报告不会覆盖旧文档</p></div></header><div className="settings-card-body work-report-list">
      {state.records.map(record => { const doc = data.documents.find(item => item.id === record.documentId); return <article key={record.id}><strong>{doc?.title || reportTitles[record.kind]}</strong><small>{new Date(record.createdAt).toLocaleString('zh-CN')} · {record.automatic ? '定时生成' : '手动生成'} · {doc ? doc.exportedPath || '已保存到文档库' : '文档已删除'}</small><div className="settings-actions"><Button disabled={!doc} onClick={() => setPreview(record.documentId)}>查看报告</Button><Button disabled={!native || busy || !doc} onClick={() => { void saveFile(record) }}>保存 Markdown</Button>{doc?.exportedPath && <Button disabled={!native} onClick={() => { void call('open_path', { path: record.directory }).catch(reason => report(String(reason))) }}><FolderOpen size={14}/>打开目录</Button>}</div></article> })}
      {!state.records.length && <p className="muted">尚无报告，可先生成一份工作日报。</p>}
    </div></section>
    <section className="settings-card"><header className="settings-card-head"><FileText size={20}/><div><h2>对话上报管理</h2><p>普通对话默认不上报；任务主控默认上报结果与重要消息，分支继承主控规则</p></div></header><div className="settings-card-body report-roster">
      <p className="muted">进入命令台的消息显示在回执中心的“命令台收件”。打开全局语音后，按此处允许播报及全局范围提醒；修改规则只接收之后的新回执。</p>
      {center.agents.map(agent => <article key={agent.sessionId}><strong>{agent.name}</strong><ConversationReporting data={data} update={update} sessionId={agent.sessionId}/></article>)}
      {!center.agents.length && <p className="muted">连接引擎读取会话后，可在这里设置每个对话。</p>}
    </div></section>
    {preview && <Modal title="工作报告" onClose={() => setPreview('')}><pre className="report-preview">{data.documents.find(item => item.id === preview)?.body || '文档已不存在'}</pre></Modal>}
  </>
}
