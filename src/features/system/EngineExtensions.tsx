import { useEffect, useState } from 'react'
import { Boxes, ExternalLink, FileText, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import { Button, Empty, Field } from '@/components/ui'
import { call, rpc } from '@/lib/native'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'
import {
  pluginState,
  readPluginInventory,
  readSessionSkills,
  skillSessionTitle,
  type PluginInventory,
  type PluginRow,
  type SessionSkill,
  type SkillSession,
} from './extension-catalog'
import './extensions.css'
import { LocalMcpControls } from './LocalMcpControls'
import { ExternalExtensions } from './ExternalExtensions'

function PluginRows({ rows, query }: { rows: PluginRow[]; query: string }) {
  const visible = rows.filter(row => `${row.moduleName} ${row.entryId || ''} ${row.meta?.title?.zh || ''} ${row.meta?.title?.en || ''}`.toLowerCase().includes(query.toLowerCase()))
  if (!visible.length) return <p className="catalog-empty">{rows.length ? '没有匹配的插件' : '当前分组没有插件条目'}</p>
  return <ul className="catalog-list">{visible.map((row, index) => <li key={`${row.entryId}-${row.moduleName}-${index}`}>
    <div className="catalog-row-heading"><strong>{row.meta?.title?.zh || row.meta?.title?.en || row.moduleName}</strong><span className={`tag ${row.fiberPhase === 'failed' ? 'warning' : ''}`}>{pluginState(row)}</span></div>
    <small>{row.moduleName}{row.entryId ? ` · ${row.entryId}` : ''}</small>
    {(row.meta?.description?.zh || row.meta?.description?.en) && <p>{row.meta.description.zh || row.meta.description.en}</p>}
    {row.condition && <p>启用条件 <code>{row.condition}</code></p>}
    {row.diagnostic && <p className="catalog-error">{row.diagnostic}</p>}
  </li>)}</ul>
}

export function EngineExtensions({ running, directory, report }: { running: boolean; directory?: string; report: (message: string) => void }) {
  const [inventory, setInventory] = useState<PluginInventory>()
  const [inventoryError, setInventoryError] = useState('')
  const [sessions, setSessions] = useState<SkillSession[]>([])
  const [sessionError, setSessionError] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [skills, setSkills] = useState<SessionSkill[]>()
  const [skillError, setSkillError] = useState('')
  const [loading, setLoading] = useState(false)
  const [skillLoading, setSkillLoading] = useState(false)
  const [revision, setRevision] = useState(0)
  useViewportRefresh(() => setRevision(value => value + 1))
  const [query, setQuery] = useState('')

  useEffect(() => {
    let cancelled = false
    setInventory(undefined)
    setInventoryError('')
    setSessionError('')
    setSessions([])
    setLoading(running)
    if (!running) { setSessionId(''); return }
    const inventoryRequest = readPluginInventory(rpc).then(value => {
      if (!cancelled) setInventory(value)
    }).catch(error => { if (!cancelled) setInventoryError(String(error)) })
    const sessionRequest = rpc<{ items: SkillSession[] }>('session/list', { _request: {} }).then(value => {
      if (cancelled) return
      setSessions(value.items)
      setSessionId(current => value.items.some(session => session.sessionId === current) ? current : (value.items.find(session => session.cwd === directory) || value.items[0])?.sessionId || '')
    }).catch(error => { if (!cancelled) { setSessionError(String(error)); setSessionId('') } })
    void Promise.allSettled([inventoryRequest, sessionRequest]).then(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [running, revision, directory])

  useEffect(() => {
    let cancelled = false
    setSkills(undefined)
    setSkillError('')
    setSkillLoading(running && Boolean(sessionId))
    if (!running || !sessionId) return
    void readSessionSkills(rpc, sessionId).then(value => { if (!cancelled) setSkills(value.skills) })
      .catch(error => { if (!cancelled) setSkillError(String(error)) })
      .finally(() => { if (!cancelled) setSkillLoading(false) })
    return () => { cancelled = true }
  }, [running, sessionId, revision])

  const selected = sessions.find(session => session.sessionId === sessionId)
  return <div className="engine-catalog">
    <ExternalExtensions running={running} revision={revision} report={report} />
    <LocalMcpControls revision={revision} />
    <div className="extension-hero"><div className="quick-icon green"><Boxes size={26} /></div><div><h2>官方引擎运行清单</h2><p>这里核对 Harness 实际加载的插件与会话 Skills；上方管理自定义扩展的源码与版本。报告自动化继续在“报告与上报”配置，指令继续在指令台使用。</p><div className="row"><Button variant="primary" disabled={!running} onClick={() => { void call('engine_open_ui').catch(error => report(String(error))) }}><ExternalLink size={15} />打开扩展配置</Button><Button disabled={!running || loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={15} />刷新扩展与方法</Button></div></div></div>
    {!running ? (
      <Empty
        icon={<Boxes size={30} />}
        title="等待官方引擎就绪"
        text="工作台会自动启动 DeepSeek Harness。连接完成后即可查看实际插件与会话 Skills；若长时间未就绪，可到设置重试启动。"
      />
    ) : (
      <>

      <section className="panel catalog-panel"><div className="panel-header"><h3>原生 Harness 插件</h3><span className="tag">{inventory ? `${inventory.entries.length} 个宿主条目` : '读取中'}</span></div>
        <label className="catalog-search"><Search size={16} /><input aria-label="搜索插件名称或条目" placeholder="搜索插件名称或条目" value={query} onChange={event => setQuery(event.target.value)} /></label>
        {inventoryError && <p role="alert" className="catalog-error">插件清单读取失败 {inventoryError}</p>}
        {!inventory && !inventoryError && <p className="catalog-empty"><LoaderCircle size={16} className="spin" />正在读取官方插件清单</p>}
        {inventory && <><details open><summary>宿主插件</summary><PluginRows rows={inventory.entries} query={query} /></details>{inventory.agentPresets?.map(preset => <details key={preset.id}><summary>{preset.name || preset.id}{preset.isDefault ? ' · 默认预设' : ''} · {preset.rows.length} 个条目</summary>{preset.broken ? <p role="alert" className="catalog-error">预设读取失败 {preset.broken}</p> : <PluginRows rows={preset.rows} query={query} />}</details>)}</>}
      </section>
      <section className="panel catalog-panel"><div className="panel-header"><h3>会话 Skills 方法库</h3><FileText size={17} /></div><div className="catalog-session"><Field label="查看哪个会话的方法"><select aria-label="Skills 所属会话" value={sessionId} disabled={loading || !sessions.length} onChange={event => setSessionId(event.target.value)}><option value="">{loading ? '正在读取会话' : '选择已有会话'}</option>{sessions.map(session => <option key={session.sessionId} value={session.sessionId}>{skillSessionTitle(session)}</option>)}</select></Field>{selected?.cwd && <p>会话工作目录 <code>{selected.cwd}</code></p>}</div>
        {sessionError && <p role="alert" className="catalog-error">会话列表读取失败 {sessionError}</p>}
        {!loading && !sessionError && !sessions.length && <p className="catalog-empty">先在工作场景中创建一次对话，即可查看该会话的可用方法。</p>}
        {skillLoading && <p className="catalog-empty"><LoaderCircle size={16} className="spin" />正在读取此会话的 Skills</p>}
        {skillError && <p role="alert" className="catalog-error">Skills 读取失败 {skillError}</p>}
        {skills && !skills.length && <p className="catalog-empty">官方目录返回此会话当前没有可供用户调用的 Skills。</p>}
        {skills && skills.length > 0 && <ul className="catalog-list">{skills.map(skill => <li key={`${skill.name}-${skill.path || ''}`}><div className="catalog-row-heading"><strong>/{skill.name}</strong><span className="tag">{skill.modelInvocable ? '用户与模型可调用' : '仅用户可调用'}</span></div><p>{skill.description}</p>{skill.whenToUse && <p>适用情况 {skill.whenToUse}</p>}{skill.path && <small>来源 <code>{skill.path}</code></small>}</li>)}</ul>}
      </section>
      </>
    )}
  </div>
}
