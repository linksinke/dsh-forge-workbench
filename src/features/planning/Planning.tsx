import { Fragment, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { ArrowRight, Plus, WandSparkles } from 'lucide-react'
import { AddButton, Button, Empty, Field, Modal, dateLabel } from '@/components/ui'
import { now, uid, type AppData, type Task, type TaskPriority } from '@/model'
import { defaultTaskColumnWeights, normalizeTaskColumnWeights, resizeTaskColumnWidths, taskColumnMinWidth, taskPriority, type TaskColumnWeights } from './task-board'
import './planning.css'

interface Props { data: AppData; update: (fn: (s: AppData) => AppData) => void; report: (s: string) => void }
const statusLabels: Record<Task['status'], string> = { todo: '待开始', doing: '进行中', done: '已完成' }
const priorityLabels: Record<TaskPriority, string> = { normal: '不急', urgent: '急' }
const taskStatuses = ['todo', 'doing', 'done'] as const
const taskColumnsStorageKey = 'dsh.tasks.column-weights'

function storedTaskColumnWeights(): TaskColumnWeights {
  if (typeof window === 'undefined') return [...defaultTaskColumnWeights]
  try { return normalizeTaskColumnWeights(JSON.parse(window.localStorage.getItem(taskColumnsStorageKey) || 'null')) }
  catch { return [...defaultTaskColumnWeights] }
}

export function TasksPage({ data, update, initialSelected = '' }: Props & { initialSelected?: string }) {
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [detail, setDetail] = useState('')
  const [priority, setPriority] = useState<TaskPriority>('normal')
  const [scope, setScope] = useState('all')
  const [columnWeights, setColumnWeights] = useState(storedTaskColumnWeights)
  const [resizing, setResizing] = useState(false)
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; divider: 0 | 1; x: number; widths: number[] } | null>(null)
  useEffect(() => { if (initialSelected) { setScope('all'); document.getElementById(`task-${initialSelected}`)?.scrollIntoView({ block: 'center' }) } }, [initialSelected])
  useEffect(() => {
    try { window.localStorage.setItem(taskColumnsStorageKey, JSON.stringify(columnWeights)) } catch { /* Layout persistence is optional. */ }
  }, [columnWeights])
  const tasks = data.tasks.filter(t => scope === 'all' || t.sceneId === data.sceneId)
  // Fractional weights below 1fr can leave free space when a track hits its
  // minimum. Use relative factors totaling 100 and an explicit track minimum;
  // keep the stored proportions unchanged so existing layout preferences work.
  const columnTemplate = columnWeights.map(weight => `minmax(${taskColumnMinWidth}px, ${weight * 100}fr)`).join(' 9px ')
  const change = (id: string, status: Task['status']) => update(s => ({ ...s, tasks: s.tasks.map(t => t.id === id ? { ...t, status, updatedAt: now() } : t) }))
  const changePriority = (id: string, value: TaskPriority) => update(s => ({ ...s, tasks: s.tasks.map(t => t.id === id ? { ...t, priority: value, updatedAt: now() } : t) }))
  const columnWidths = () => Array.from(board.current?.querySelectorAll<HTMLElement>('.kanban-column') || []).map(item => item.getBoundingClientRect().width)
  const setDivider = (divider: 0 | 1, delta: number, widths = columnWidths()) => setColumnWeights(resizeTaskColumnWidths(widths, divider, delta))
  const finishResize = (event?: PointerEvent<HTMLDivElement>) => {
    drag.current = null
    setResizing(false)
    if (event?.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const divider = (index: 0 | 1) => <div className="task-column-divider" role="separator" aria-label={`调整${statusLabels[taskStatuses[index]]}与${statusLabels[taskStatuses[index + 1]]}列宽`} aria-orientation="vertical" aria-valuenow={Math.round(columnWeights[index] * 100)} tabIndex={0} title="拖动调整列宽，双击恢复三等分"
    onPointerDown={event => { if (event.button !== 0) return; const widths = columnWidths(); if (widths.length !== 3) return; event.preventDefault(); drag.current = { id: event.pointerId, divider: index, x: event.clientX, widths }; setResizing(true); event.currentTarget.setPointerCapture(event.pointerId) }}
    onPointerMove={event => { const active = drag.current; if (!active || active.id !== event.pointerId) return; setDivider(active.divider, event.clientX - active.x, active.widths) }}
    onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={() => finishResize()}
    onDoubleClick={() => setColumnWeights([...defaultTaskColumnWeights])}
    onKeyDown={event => { if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return; event.preventDefault(); if (event.key === 'Home') setColumnWeights([...defaultTaskColumnWeights]); else setDivider(index, (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 50 : 20)) }}><span /></div>
  const closeAdd = () => { setAdding(false); setTitle(''); setDetail(''); setPriority('normal') }
  return <div className={`page planning-page tasks-page ${resizing ? 'task-columns-resizing' : ''}`} aria-label="任务中心">
    <div className="planning-toolbar"><div className="segmented"><button className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}>全部场景</button><button className={scope === 'scene' ? 'active' : ''} onClick={() => setScope('scene')}>当前场景</button></div><div className="planning-toolbar-actions"><span className="muted">{tasks.filter(t => t.status === 'done').length} / {tasks.length} 已完成</span><AddButton onClick={() => setAdding(true)}>新建任务</AddButton></div></div>
    <div className="kanban" ref={board} style={{ gridTemplateColumns: columnTemplate } as CSSProperties}>
      {taskStatuses.map((status, index) => <Fragment key={status}>{index > 0 && divider((index - 1) as 0 | 1)}<section className={`kanban-column ${status}`}><header><span className={`task-dot ${status}`} /><h3>{statusLabels[status]}</h3><span>{tasks.filter(t => t.status === status).length}</span><button className="icon-button" title="添加任务" onClick={() => setAdding(true)}><Plus size={15} /></button></header>{tasks.filter(t => t.status === status).map(task => {
        const urgency = taskPriority(task)
        return <article className={`task-card ${urgency} ${initialSelected === task.id ? 'focused-entity' : ''}`} id={`task-${task.id}`} key={task.id}><div className="task-card-tags"><span className="scene-tag" title={data.scenes.find(s => s.id === task.sceneId)?.title || '场景'}>{data.scenes.find(s => s.id === task.sceneId)?.title || '场景'}</span><select className={`task-priority-select ${urgency}`} aria-label={`${task.title}紧急程度`} title="设置紧急程度" value={urgency} onChange={event => changePriority(task.id, event.target.value as TaskPriority)}>{Object.entries(priorityLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></div><h3 title={task.title}>{task.title}</h3>{task.detail && <p title={task.detail}>{task.detail}</p>}<footer><small>{dateLabel(task.updatedAt)}</small><select aria-label={`${task.title}状态`} value={task.status} onChange={event => change(task.id, event.target.value as Task['status'])}>{Object.entries(statusLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></footer></article>
      })}{tasks.filter(t => t.status === status).length === 0 && <div className="column-empty">{status === 'todo' ? '给下一步留个位置' : status === 'doing' ? '专注推进一件事' : '每一次完成都值得记录'}</div>}</section></Fragment>)}
    </div>
    {adding && <Modal title="创建任务" onClose={closeAdd}><form onSubmit={event => { event.preventDefault(); update(s => ({ ...s, tasks: [{ id: uid(), title: title.trim(), detail: detail.trim(), sceneId: s.sceneId, status: 'todo', priority, createdAt: now(), updatedAt: now() }, ...s.tasks] })); closeAdd() }}><Field label="准备完成什么"><input autoFocus required placeholder="一个具体、可检查的结果" value={title} onChange={event => setTitle(event.target.value)} /></Field><Field label="紧急程度"><div className="task-priority-picker" role="group" aria-label="新任务紧急程度">{Object.entries(priorityLabels).map(([key, label]) => <button type="button" className={priority === key ? 'active' : ''} aria-pressed={priority === key} onClick={() => setPriority(key as TaskPriority)} key={key}>{label}</button>)}</div></Field><Field label="说明与验收"><textarea rows={5} value={detail} onChange={event => setDetail(event.target.value)} placeholder="需要哪些资料，完成后如何验证…" /></Field><div className="modal-actions"><Button onClick={closeAdd}>取消</Button><Button type="submit" variant="primary" disabled={!title.trim()}>创建任务</Button></div></form></Modal>}
  </div>
}

export function ReviewPage({ data, update, report }: Props) {
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [evidence, setEvidence] = useState('')
  const [learned, setLearned] = useState('')
  const [next, setNext] = useState('')
  const createTask = (text: string) => { update(s => ({ ...s, tasks: [{ id: uid(), title: text.slice(0, 100), detail: text, sceneId: s.sceneId, status: 'todo', priority: 'normal', createdAt: now(), updatedAt: now() }, ...s.tasks] })); report('改进行动已加入任务中心') }
  return <div className="page planning-page review-page" aria-label="复盘与进化"><div className="planning-toolbar"><div className="review-counts"><span>{data.reviews.length} 份复盘</span><span className="muted">{data.reviews.filter(review => review.next.trim()).length} 项改进方向</span></div><AddButton onClick={() => setAdding(true)}>写一份复盘</AddButton></div><div className="review-content">{data.reviews.length ? <div className="review-grid">{data.reviews.map(r => <article className="review-card" key={r.id}><div className="eyebrow">{dateLabel(r.createdAt)}</div><h2>{r.title}</h2><h4>发生了什么</h4><p>{r.evidence}</p><h4>新的理解</h4><p>{r.learned}</p><h4>下次行动</h4><p>{r.next}</p>{r.next.trim() && <Button variant="ghost" onClick={() => createTask(r.next)}>加入改进任务<ArrowRight size={14} /></Button>}</article>)}</div> : <Empty icon={<WandSparkles size={32} />} title="把经验变成自己的方法" text="完成一次学习、写作或实验后，记录事实、收获和下一步。" action={<AddButton onClick={() => setAdding(true)}>开始第一次复盘</AddButton>} />}</div>{adding && <Modal title="工作复盘" onClose={() => setAdding(false)}><form onSubmit={e => { e.preventDefault(); update(s => ({ ...s, reviews: [{ id: uid(), title: title.trim(), evidence, learned, next, createdAt: now() }, ...s.reviews] })); setAdding(false); setTitle(''); setEvidence(''); setLearned(''); setNext('') }}><Field label="复盘标题"><input autoFocus required value={title} onChange={e => setTitle(e.target.value)} placeholder="这次想复盘哪件事" /></Field><Field label="事实与证据"><textarea rows={3} required value={evidence} onChange={e => setEvidence(e.target.value)} placeholder="发生了什么，结果和预期有什么差异" /></Field><Field label="新的理解"><textarea rows={3} value={learned} onChange={e => setLearned(e.target.value)} placeholder="原因是什么，有哪些可复用的方法" /></Field><Field label="下次行动"><textarea rows={2} value={next} onChange={e => setNext(e.target.value)} placeholder="下一次准备尝试什么，怎样判断有效" /></Field><div className="modal-actions"><Button onClick={() => setAdding(false)}>取消</Button><Button type="submit" variant="primary" disabled={!title.trim() || !evidence.trim()}>保存复盘</Button></div></form></Modal>}</div>
}
