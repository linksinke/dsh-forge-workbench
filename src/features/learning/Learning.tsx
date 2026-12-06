import { useContext, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, FileText, FolderOpen, Home, MessageSquare, NotebookPen, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { Button, Field, Modal, dateLabel } from '@/components/ui'
import { ConversationExpandButton } from '@/components/ConversationExpandButton'
import { EngineChat, EngineUiBlockedContext } from '@/features/chat/EngineChat'
import { WorkspaceFiles, type ImportedFile } from '@/features/mission/WorkspaceFiles'
import { missionLabels, type useOrchestrator } from '@/features/mission/orchestrator'
import { call, native } from '@/lib/native'
import { learningMarkdown, now, uid, type AppData, type EngineStatus, type Learning, type Mission } from '@/model'
import { BilibiliSite, type LearningSiteLocation, type SiteNavigation } from './BilibiliSite'
import { bilibiliHome, bilibiliUrl, learningIdentity, learningPrompt, learningScene, resourceDirectory, sessionBelongsToLearning, sourceMarkdown } from './learning-context'
import { clampLearningSidePercent, defaultLearningSidePercent, learningSidePercentFromPointer } from './learning-layout'
import './learning.css'
import { programDirectory } from '../mission/program-workspace'

const learningSideStorageKey = 'dsh.learning.side-percent'

function storedLearningSidePercent() {
  if (typeof window === 'undefined') return defaultLearningSidePercent
  try {
    const value = Number(window.localStorage.getItem(learningSideStorageKey))
    return Number.isFinite(value) && value > 0 ? value : defaultLearningSidePercent
  } catch {
    return defaultLearningSidePercent
  }
}

export type LearningControl = Pick<ReturnType<typeof useOrchestrator>, 'sessions' | 'busy' | 'resume'>
interface Props {
  data: AppData
  update: (fn: (s: AppData) => AppData) => void
  persist: (fn: (s: AppData) => AppData) => Promise<void>
  report: (s: string) => void
  engine: EngineStatus
  control: LearningControl
  initialSelected?: string
}

/** 学习记录、实际资源目录与官方会话一一绑定；官网独立浏览。 */
export function LearningPage({ data, update, persist, report, engine, control, initialSelected = '' }: Props) {
  const parentBlocked = useContext(EngineUiBlockedContext)
  const [selected, setSelected] = useState(initialSelected || data.learning[0]?.id || '')
  const item = data.learning.find(value => value.id === selected) || data.learning[0]
  const [location, setLocation] = useState<LearningSiteLocation>({ url: bilibiliHome, title: '' })
  const [address, setAddress] = useState(bilibiliHome)
  const [navigation, setNavigation] = useState<SiteNavigation>({ id: uid(), action: 'navigate', url: bilibiliHome })
  const [adding, setAdding] = useState(false)
  const [editingNotes, setEditingNotes] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [timestamp, setTimestamp] = useState('')
  const [note, setNote] = useState('')
  const [tab, setTab] = useState<'records' | 'files'>('records')
  const [busy, setBusy] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [sidePercent, setSidePercent] = useState(storedLearningSidePercent)
  const actionLock = useRef(false)
  const workspace = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLElement>(null)
  const resizePointer = useRef<number | null>(null)
  const [filesRevision, setFilesRevision] = useState(0)
  const [conversationId, setConversationId] = useState(item?.sessionId || '')
  useEffect(() => { if (initialSelected) setSelected(initialSelected) }, [initialSelected])
  useEffect(() => { setConversationId(item?.sessionId || ''); setTimestamp(''); setNote('') }, [item?.id, item?.sessionId])
  useEffect(() => {
    try { window.localStorage.setItem(learningSideStorageKey, sidePercent.toFixed(2)) } catch { /* Layout persistence is optional. */ }
  }, [sidePercent])
  const mission = data.missions.find(value => value.id === item?.missionId)
  const session = control.sessions.find(value => value.sessionId === item?.sessionId)
  const bound = Boolean(item && session && sessionBelongsToLearning(item, session))
  const foreignConversation = Boolean(item?.sessionId && conversationId && conversationId !== item.sessionId)
  const availableConversation = Boolean(conversationId && control.sessions.some(value => value.sessionId === conversationId))
  const scene = learningScene(data, item)

  const setConstrainedSidePercent = (requested: number) => {
    const width = workspace.current?.getBoundingClientRect().width
    setSidePercent(width ? clampLearningSidePercent(width, requested) : requested)
  }
  const resizeSide = (event: PointerEvent<HTMLDivElement>) => {
    if (resizePointer.current !== event.pointerId) return
    const bounds = workspace.current?.getBoundingClientRect()
    if (bounds) setSidePercent(learningSidePercentFromPointer(bounds.left, bounds.width, event.clientX))
  }
  const finishResize = (event?: PointerEvent<HTMLDivElement>) => {
    resizePointer.current = null
    setResizing(false)
    if (event?.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const navigate = (value: string) => {
    try { const target = bilibiliUrl(value); setNavigation({ id: uid(), action: 'navigate', url: target }); setAddress(target) }
    catch (error) { report(String(error)) }
  }
  const pageChanged = (next: LearningSiteLocation) => {
    setLocation(current => ({ url: next.url, title: next.title ?? (current.url === next.url ? current.title : '') }))
    setAddress(next.url)
  }
  const openAdd = () => { setTitle(native ? location.title?.replace(/[_-]哔哩哔哩.*$/, '').trim() || '' : ''); setUrl(native ? location.url : ''); setAdding(true) }
  const patchItem = (id: string, change: Partial<Learning>) => update(state => ({ ...state, learning: state.learning.map(value => value.id === id ? { ...value, ...change } : value) }))
  const act = async (action: () => Promise<void>) => {
    if (actionLock.current) return
    actionLock.current = true
    setBusy(true)
    try { await action() } catch (error) { report(String(error)) }
    finally { actionLock.current = false; setBusy(false) }
  }
  const prepare = async (record: Learning): Promise<Learning> => {
    if (!native) throw new Error('请在桌面程序中连接学习资源目录与 DSH 会话')
    const targetScene = learningScene(data, record)
    const directory = record.directory || resourceDirectory({ ...targetScene, directory: programDirectory(data) }, uid())
    const prepared = { ...record, directory, sceneId: targetScene.id }
    // 先持久化路径，再初始化来源文件；失败保留记录，可重试，不覆盖已有资料。
    await persist(state => ({ ...state, learning: state.learning.map(value => value.id === record.id ? { ...value, directory, sceneId: targetScene.id } : value) }))
    const sourcePath = `${directory}\\学习来源.md`
    try { await call('read_document', { path: sourcePath }) }
    catch {
      await call('write_document', { path: sourcePath, content: sourceMarkdown(prepared), expectedRevision: null })
    }
    setFilesRevision(value => value + 1)
    return prepared
  }
  const start = () => { if (item) void act(async () => {
    const record = await prepare(item)
    let target = data.missions.find(value => value.id === record.missionId)
    if (target && (target.sessionId !== record.sessionId || target.directory !== record.directory)) throw new Error('学习目标与会话目录不一致，请检查原记录')
    if (!target) {
      if (record.sessionId) throw new Error('此记录已有关联会话，请先核对原会话，避免重复投递')
      const id = uid(), sessionId = uid(), at = now()
      target = { id, sessionId, requestId: uid(), title: `学习 · ${record.title}`, goal: learningPrompt(record, record.directory!), sceneId: record.sceneId!, directory: record.directory!, mode: 'learning', status: 'queued', createdAt: at, updatedAt: at } satisfies Mission
      const created = target
      await persist(state => ({ ...state,
        learning: state.learning.map(value => value.id === record.id ? { ...value, sessionId, missionId: id } : value),
        missions: [created, ...state.missions],
      }))
      setConversationId(sessionId)
    } else setConversationId(target.sessionId)
    setTab('files')
    await control.resume(target)
    report('已连接本课学习目标，可在下方 DSH 对话继续提问；文件会显示在资源中')
  }) }
  const importFile = (file: ImportedFile) => {
    if (!item) return
    update(state => {
      const existing = state.documents.find(value => value.exportedPath === file.path)
      const id = existing?.id || uid()
      return { ...state,
        learning: state.learning.map(value => value.id === item.id && /(?:^|[\\/])学习总结\.md$/i.test(file.path) ? { ...value, summary: file.body } : value),
        documents: [{ id, title: file.title, body: file.body, sceneId: item.sceneId || scene.id, updatedAt: now(), exportedPath: file.path, exportedRevision: file.revision }, ...state.documents.filter(value => value.id !== id)] }
    })
    report('实际文件已收进文档工坊，保留来源路径与版本')
  }
  const saveNotes = () => { if (item) void act(async () => {
    const prepared = await prepare(item)
    const path = `${prepared.directory}\\时间笔记-${uid()}.md`
    const result = await call<{ revision: string }>('write_document', { path, content: learningMarkdown(prepared), expectedRevision: null })
    patchItem(item.id, { exportedPath: path, exportedRevision: result.revision })
    setFilesRevision(value => value + 1)
    report(`笔记已保存到 ${path}`)
  }) }

  return <EngineUiBlockedContext.Provider value={parentBlocked || adding || editingNotes || previewOpen || resizing}>
    <div className="learning-workspace" ref={workspace} style={{ '--learning-side-width': `${sidePercent}%` } as CSSProperties}>
      <section className="learning-browser" aria-label="B 站学习浏览器">
        <header className="learning-browser-toolbar">
          <div className="learning-browser-actions">
            <button className="icon-button" title="后退" aria-label="后退" onClick={() => setNavigation({ id: uid(), action: 'back' })}><ArrowLeft size={15} /></button>
            <button className="icon-button" title="前进" aria-label="前进" onClick={() => setNavigation({ id: uid(), action: 'forward' })}><ArrowRight size={15} /></button>
            <button className="icon-button" title="B 站首页" aria-label="B 站首页" onClick={() => navigate(bilibiliHome)}><Home size={15} /></button>
            <button className="icon-button" title="刷新官网" aria-label="刷新官网" onClick={() => setNavigation({ id: uid(), action: 'reload' })}><RefreshCw size={14} /></button>
          </div>
          <form onSubmit={event => { event.preventDefault(); navigate(address) }}><input aria-label="B 站地址" value={address} onChange={event => setAddress(event.target.value)} placeholder="https://www.bilibili.com/" /><button title="前往地址" aria-label="前往地址"><ArrowRight size={14} /></button></form>
          <button className="learning-record-button" onClick={openAdd} title="将当前网页加入学习记录"><Plus size={14} />记录</button>
        </header>
        <BilibiliSite navigation={navigation} onNavigate={pageChanged} />
      </section>

      <div className="learning-splitter" role="separator" aria-label="调整官网与学习面板宽度" aria-orientation="vertical" aria-valuenow={Math.round(sidePercent)} aria-valuemin={26} aria-valuemax={70} tabIndex={0} title="拖动调整宽度，双击恢复默认"
        onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); resizePointer.current = event.pointerId; setResizing(true); event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={resizeSide} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={() => finishResize()}
        onDoubleClick={() => setConstrainedSidePercent(defaultLearningSidePercent)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          setConstrainedSidePercent(sidePercent + (event.key === 'ArrowLeft' ? 3 : -3))
        }}><span /></div>

      <aside className="learning-side" ref={side}>
        <section className="learning-records" aria-label="学习记录与资源">
          <header className="learning-panel-heading"><strong>学习记录 <small>{data.learning.length}</small></strong><button className="icon-button" aria-label="添加学习记录" title="添加学习记录" onClick={openAdd}><Plus size={16} /></button></header>
          <div className="learning-current"><select aria-label="选择学习记录" value={item?.id || ''} disabled={busy || !data.learning.length} onChange={event => setSelected(event.target.value)}>{!data.learning.length && <option value="">从 B 站选择一段视频开始</option>}{data.learning.map(value => <option key={value.id} value={value.id}>{value.title}</option>)}</select>{item && <button className="icon-button" aria-label="在左侧打开本课来源" title="在左侧打开本课来源" onClick={() => navigate(item.url)}><ArrowLeft size={14} /></button>}</div>
          <div className="learning-tabs" role="tablist" aria-label="学习资料"><button role="tab" aria-selected={tab === 'records'} onClick={() => setTab('records')}>学习历程</button><button role="tab" aria-selected={tab === 'files'} onClick={() => setTab('files')}>资源与产出</button>{item && <button className="learning-notes-button" title="时间笔记" onClick={() => setEditingNotes(true)}><NotebookPen size={13} />笔记</button>}</div>
          <div className="learning-record-body">
            {tab === 'records' ? data.learning.length ? data.learning.map(value => {
              const linked = data.missions.find(target => target.id === value.missionId)
              return <button className={`learning-history-item ${value.id === item?.id ? 'active' : ''}`} key={value.id} disabled={busy} onClick={() => setSelected(value.id)}><span className="learning-history-dot" /><div><strong>{value.title}</strong><small>{dateLabel(value.createdAt)} · {linked ? missionLabels[linked.status] : '已记录'} · {value.notes.length} 条笔记</small><p>{value.summary || (value.directory ? '资源目录已关联' : '开始学习后创建独立资源目录')}</p></div></button>
            }) : <div className="learning-empty"><BookOpen size={24} /><p>浏览左侧官网，把想学的视频加入记录。</p><Button onClick={openAdd}><Plus size={13} />记录当前页面</Button></div>
            : item?.directory ? <>
              <div className="learning-directory"><FolderOpen size={14} /><span title={item.directory}>{item.directory}</span><button className="icon-button" title="打开资源目录" aria-label="打开资源目录" onClick={() => { void call('open_path', { path: item.directory }).catch(error => report(String(error))) }}><FolderOpen size={14} /></button></div>
              <p className="learning-resource-hint">字幕、课件放进此目录；对话生成的文件也在这里。</p>
              <WorkspaceFiles directory={item.directory} revision={`${filesRevision}:${mission?.updatedAt || ''}:${session?.updatedAt || ''}`} report={report} onImport={importFile} onPreviewChange={setPreviewOpen} />
            </> : <div className="learning-empty"><FolderOpen size={24} /><p>开始学习后，将关联独立的资源文件夹。</p>{item && <Button disabled={busy} onClick={() => { void act(async () => { await prepare(item); report('学习资源目录已创建') }) }}>建立资源目录</Button>}</div>}
          </div>
        </section>

        <section className="learning-conversation" aria-label="学习 DSH 对话">
          <header className="learning-panel-heading"><div className="learning-conversation-title"><strong>学习对话</strong><ConversationExpandButton region={side} /></div><div className="learning-conversation-actions">{item && <button className="learning-start-button" disabled={busy || control.busy || (!native)} onClick={start}><Sparkles size={13} />{busy ? '准备中' : item.missionId ? '连接本课' : '开始学习'}</button>}</div></header>
          {foreignConversation && <div className="learning-conversation-warning">当前是其他官方会话，未绑定到本课资源。<button onClick={() => setConversationId(item?.sessionId || '')}>返回本课</button></div>}
          {session && !bound && !foreignConversation && <p className="learning-conversation-warning">官方会话目录与记录不一致，请在会话中检查工作目录。</p>}
          {availableConversation ? <EngineChat scope="learning" engine={engine} sessionId={conversationId} onSessionChange={setConversationId} hideHeader /> : <div className="learning-empty learning-chat-empty"><MessageSquare size={25} /><strong>{item?.sessionId ? '等待本课官方会话连接' : '边看，边聊，边产出'}</strong><p>{!native ? '桌面程序会在此直接显示官方 DSH 对话。' : item ? '点击开始学习，将来源、笔记和资源目录交给 DSH。' : '先记录视频，再开始学习对话。'}</p>{item?.sessionId && engine.status !== 'running' && <small>请连接官方引擎后重试</small>}</div>}
        </section>
      </aside>
    </div>

    {adding && <Modal title="记录学习资料" onClose={() => setAdding(false)}><form onSubmit={event => { event.preventDefault(); try {
      const target = bilibiliUrl(url)
      const identity = learningIdentity(target)
      const existing = data.learning.find(value => { try { return learningIdentity(value.url) === identity } catch { return false } })
      if (existing) { setSelected(existing.id); setAdding(false); report('已切换到这段内容的学习记录'); return }
      const id = uid()
      update(state => ({ ...state, learning: [{ id, title: title.trim(), url: target, notes: [], summary: '', createdAt: now(), sceneId: learningScene(state).id }, ...state.learning] }))
      setSelected(id); setAdding(false); setTab('records')
    } catch (error) { report(String(error)) } }}>
      <Field label="视频 / 课程名称"><input required autoFocus value={title} onChange={event => setTitle(event.target.value)} placeholder="给这次学习起个名字" /></Field>
      <Field label="B 站官网地址"><input required value={url} onChange={event => setUrl(event.target.value)} placeholder="https://www.bilibili.com/video/BV…" /></Field>
      {!native && <p className="muted">请粘贴要记录的视频链接；官网内的跳转不会自动同步到工作台地址栏。</p>}
      <p className="muted">同一视频同一分 P 共用一份学习记录。课程资源目录将在首次开始学习时创建。</p>
      <div className="modal-actions"><Button onClick={() => setAdding(false)}>取消</Button><Button type="submit" variant="primary" disabled={!title.trim() || !url.trim()}>保存记录</Button></div>
    </form></Modal>}
    {editingNotes && item && <Modal title={`${item.title} · 时间笔记`} onClose={() => setEditingNotes(false)}>
      <form onSubmit={event => { event.preventDefault(); if (!note.trim()) return; patchItem(item.id, { notes: [...item.notes, { id: uid(), timestamp: timestamp.trim(), body: note.trim(), createdAt: now() }] }); setTimestamp(''); setNote('') }}>
        <Field label="时间点"><input value={timestamp} onChange={event => setTimestamp(event.target.value)} placeholder="例如 12:30" /></Field>
        <Field label="观点或问题"><textarea rows={3} value={note} onChange={event => setNote(event.target.value)} /></Field><Button type="submit" disabled={!note.trim()}><Plus size={13} />追加笔记</Button>
      </form>
      <div className="learning-note-list">{item.notes.map(value => <article key={value.id}><header><small>{value.timestamp || '随记'}</small><button className="icon-button" aria-label={`删除 ${value.timestamp || '随记'} 笔记`} title="删除此条笔记" onClick={() => patchItem(item.id, { notes: item.notes.filter(note => note.id !== value.id) })}><Trash2 size={12} /></button></header><p>{value.body}</p></article>)}</div>
      <Field label="我的总结"><textarea rows={4} value={item.summary} onChange={event => patchItem(item.id, { summary: event.target.value })} /></Field>
      <div className="modal-actions"><Button onClick={() => setEditingNotes(false)}>完成</Button><Button variant="primary" disabled={busy || !native} onClick={saveNotes}><FileText size={13} />保存笔记到资源目录</Button></div>
    </Modal>}
  </EngineUiBlockedContext.Provider>
}
