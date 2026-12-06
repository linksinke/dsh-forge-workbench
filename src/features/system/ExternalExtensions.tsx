import { useEffect, useRef, useState } from 'react'
import { Box, CheckCircle2, ChevronRight, FileCode2, FolderOpen, GitBranch, Import, LoaderCircle, Package, PlugZap, RefreshCw, Search, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui'
import { native } from '@/lib/native'
import { extensionManager } from './extension-manager-client'
import type { ExtensionInspection, ExtensionKind, ExtensionManager, ExtensionSnapshot, ExtensionVersionView } from './extension-manager'
import './external-extensions.css'

const kindLabels: Record<ExtensionKind, string> = { plugin: 'Plugin', skill: 'Skill', mcp: 'MCP' }
type Manager = ExtensionManager
type Inspection = ExtensionInspection
type KindFilter = 'all' | ExtensionKind
type Actions = {
  install: (version: ExtensionVersionView) => void
  activate: (version: ExtensionVersionView) => void
  enable: (version: ExtensionVersionView) => void
  open: (path: string) => void
  candidate: (version: ExtensionVersionView) => void
}

/** States are independent: an old running version and a newly selected version may coexist. */
export function ExtensionVersionBadges({ version }: { version: ExtensionVersionView }) {
  return <span className="extension-version-badges"><span className={'extension-badge ' + (version.installed ? 'installed' : 'candidate')}>{version.installed ? '已安装' : '已归档'}</span>{version.selected && <span className="extension-badge selected">当前选择</span>}{version.runtimeActive === true && <span className="extension-badge active">当前运行</span>}{version.pendingRestart && <span className="extension-badge pending">待重启</span>}{version.conflict && <span className="extension-badge conflict">冲突</span>}{version.enabled !== undefined && <span className="extension-badge">{version.enabled ? '已启用' : '已停用'}</span>}{version.selected && version.runtimeActive === undefined && !version.pendingRestart && <span className="extension-badge">运行待核验</span>}</span>
}

export function ExtensionLibrary({ snapshot, selected, onSelect, actions, busy = false }: { snapshot: ExtensionSnapshot; selected: string; onSelect: (id: string) => void; actions: Actions; busy?: boolean }) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const groups = new Map<string, ExtensionVersionView[]>()
  for (const version of snapshot.versions) { const group = groups.get(version.id); if (group) group.push(version); else groups.set(version.id, [version]) }
  const packages = Array.from(groups.values())
  const visible = packages.filter(versions => versions.some(version => (kind === 'all' || version.kind === kind) && `${version.id} ${version.name} ${version.version}`.toLowerCase().includes(query.toLowerCase())))
  const versions = snapshot.versions.filter(version => version.id === selected).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.revision.localeCompare(a.revision))
  const heading = versions[0]
  const candidates = snapshot.candidates.filter(candidate => candidate.id === selected)
  const needsReconcile = snapshot.pendingOperations.some(operation => operation.id === selected)
  return <div className="extension-library">
    <aside className="extension-package-list" aria-label="扩展包列表"><label className="extension-filter-search"><Search size={14} /><input aria-label="查找外部扩展" placeholder="名称、ID 或版本" value={query} onChange={event => setQuery(event.target.value)} /></label><div className="extension-kind-filters" role="group" aria-label="扩展类型">{(['all', 'plugin', 'mcp', 'skill'] as const).map(value => <button key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>{value === 'all' ? '全部' : kindLabels[value]}</button>)}</div><div className="extension-package-scroll">
      {visible.map(items => { const first = items[0]; const current = items.find(item => item.selected); const conflict = items.some(item => item.conflict); return <button key={first.id} className={'extension-package ' + (first.id === selected ? 'selected' : '')} aria-pressed={first.id === selected} onClick={() => onSelect(first.id)}><span className="extension-package-icon">{first.kind === 'mcp' ? <PlugZap size={18} /> : first.kind === 'skill' ? <FileCode2 size={18} /> : <Package size={18} />}</span><span><strong>{first.name}</strong><small>{kindLabels[first.kind]} · {items.length} 个已归档版本</small><small>{current ? `当前选择 ${current.version}` : '尚未选择启用版本'}</small>{(conflict || items.some(item => item.pendingRestart)) && <em>{conflict ? '存在冲突' : '等待重启生效'}</em>}</span><ChevronRight size={14} /></button> })}
      {!visible.length && <p className="extension-empty">{packages.length ? '没有匹配的扩展包' : '导入你的第一个扩展，来源与不同版本会保留在这里。'}</p>}
    </div></aside>
    <section className="extension-package-detail" aria-label="扩展版本详情">{heading ? <><header><span className="extension-eyebrow">{kindLabels[heading.kind]} · {heading.id}</span><h3>{heading.name}</h3><p>源码版本分别归档；官方配置选择一个同名版本，实际运行状态另行核对。</p></header>{!snapshot.runtimeAvailable && <p className="extension-package-pending" role="status">连接引擎后可安装、启用和核对回执；离线仍可管理源码与升级候选。</p>}{needsReconcile && <p className="extension-package-pending" role="status">此扩展有操作待核对回执，确认前暂停安装、切换与启停。</p>}<div className="extension-version-table" role="list" aria-label="扩展版本列表">{versions.map(version => <article className="extension-version-card" role="listitem" key={version.revision}><div className="extension-version-title"><div><strong>{version.version}</strong><code title={version.sha256}>{version.sha256.slice(0, 12)}</code></div><ExtensionVersionBadges version={version} /></div>{version.note && <p>{version.note}</p>}{version.conflict && <p className="extension-conflict-text" role="status"><ShieldAlert size={13} />{version.conflict}</p>}<dl className="extension-version-meta"><div><dt>导入时间</dt><dd>{new Date(version.createdAt).toLocaleString()}</dd></div><div><dt>依赖状态</dt><dd>{String(version.dependencyState)}</dd></div></dl><div className="extension-version-paths"><button title={version.sourceDirectory} onClick={() => actions.open(version.sourceDirectory)} disabled={busy || !version.sourceDirectory}><FolderOpen size={13} /><span>源码目录</span></button><button title={version.packageDirectory} onClick={() => actions.open(version.packageDirectory)} disabled={busy || !version.packageDirectory}><Box size={13} /><span>版本包目录</span></button></div><div className="extension-version-actions">{!version.installed && <Button disabled={busy || !snapshot.runtimeAvailable || needsReconcile || Boolean(version.conflict)} onClick={() => actions.install(version)}>安装此版本</Button>}{!version.selected ? <Button disabled={busy || !snapshot.runtimeAvailable || needsReconcile || Boolean(version.conflict)} onClick={() => actions.activate(version)}>{versions.some(item => item.selected && item.createdAt > version.createdAt) ? '回滚并启用此版本' : '启用此版本'}</Button> : <span className="extension-current-label"><CheckCircle2 size={13} />当前选择</span>}{version.installed && version.selected && version.enabled !== undefined && <button className="extension-enable-switch" role="switch" aria-checked={version.enabled} aria-label={`${version.name} ${version.version}启用开关`} disabled={busy || !snapshot.runtimeAvailable || needsReconcile || Boolean(version.conflict) && !version.enabled} onClick={() => actions.enable(version)}>{version.enabled ? '停用' : '启用'}</button>}<Button disabled={busy} onClick={() => actions.candidate(version)}><GitBranch size={13} />创建升级候选</Button></div></article>)}</div>{candidates.length > 0 && <section className="extension-upgrade-list" aria-label="源码与升级候选"><h4>源码与升级候选</h4><p>在候选目录修改并验证后，从该目录导入一个新版本。</p>{candidates.map(candidate => <div key={candidate.requestId}><div><strong>{candidate.version}</strong><small>{candidate.note || '基于已保留版本创建'}</small><code title={candidate.directory}>{candidate.directory}</code></div><Button disabled={busy} onClick={() => actions.open(candidate.directory)}><FolderOpen size={13} />打开目录</Button></div>)}</section>}</> : <div className="extension-detail-empty"><Package size={30} /><h3>选择一个扩展</h3><p>这里展示它的来源、版本、安装与实际生效情况。</p></div>}</section>
  </div>
}

export function ExternalExtensions({ running, revision = 0, report, manager = extensionManager }: { running: boolean; revision?: number; report: (text: string) => void; manager?: Manager }) {
  const [snapshot, setSnapshot] = useState<ExtensionSnapshot>()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [action, setAction] = useState('')
  const [showImport, setShowImport] = useState(false)
  const [directory, setDirectory] = useState('')
  const [kind, setKind] = useState<ExtensionKind>('plugin')
  const [note, setNote] = useState('')
  const [inspection, setInspection] = useState<Inspection>()
  const [inspectError, setInspectError] = useState('')
  const [inspecting, setInspecting] = useState(false)
  const [upgrade, setUpgrade] = useState<ExtensionVersionView>()
  const [upgradeVersion, setUpgradeVersion] = useState('')
  const [upgradeNote, setUpgradeNote] = useState('')
  const mounted = useRef(false), sequence = useRef(0), checking = useRef(0), mutation = useRef(false), runningRef = useRef(running)
  runningRef.current = running
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; checking.current++ } }, [])
  const accept = (value: ExtensionSnapshot) => { setSnapshot(value); setSelected(current => value.versions.some(item => item.id === current) ? current : value.versions[0]?.id || '') }
  const refresh = async () => {
    if (mutation.current) return
    const request = ++sequence.current
    setLoading(true)
    try { const value = await manager.refresh(runningRef.current); if (mounted.current && request === sequence.current) { accept(value); setError('') } }
    catch (reason) { if (mounted.current && request === sequence.current) setError(String(reason)) }
    finally { if (mounted.current && request === sequence.current) setLoading(false) }
  }
  useEffect(() => { void refresh() }, [running, revision, manager])
  const perform = async (label: string, task: () => Promise<unknown>) => {
    if (mutation.current) return
    mutation.current = true
    const request = ++sequence.current
    setAction(label); setError(''); setMessage(''); setLoading(false)
    let resultMessage = ''
    try { await task(); resultMessage = label + '已提交，请以刷新后的版本与运行状态为准。' }
    catch (reason) { if (mounted.current) setError(String(reason) + '。请核对最新状态，勿重复提交未知结果。') }
    try { const value = await manager.refresh(runningRef.current); if (mounted.current && request === sequence.current) { accept(value); if (resultMessage) { setMessage(resultMessage); report(resultMessage) } } }
    catch (reason) { if (mounted.current && request === sequence.current) setError(current => (current ? current + '\n' : '') + '状态刷新失败：' + String(reason)) }
    finally { mutation.current = false; if (mounted.current && request === sequence.current) setAction('') }
  }
  const open = (path: string) => { void manager.openPath(path).catch(reason => report('目录打开失败：' + String(reason))) }
  const check = async () => {
    if (!directory.trim() || mutation.current) return
    const request = ++checking.current
    setInspecting(true); setInspection(undefined); setInspectError('')
    try { const value = await manager.inspect(directory.trim(), kind); if (mounted.current && request === checking.current) setInspection(value) }
    catch (reason) { if (mounted.current && request === checking.current) setInspectError(String(reason)) }
    finally { if (mounted.current && request === checking.current) setInspecting(false) }
  }
  const invalidateInspection = () => { checking.current++; setInspection(undefined); setInspectError(''); setInspecting(false) }
  const importSource = (install: boolean) => perform(install ? '导入并安装' : '导入候选', async () => {
    if (!inspection || inspection.kind !== kind) throw new Error('请先检查当前目录，再确认导入')
    const value = await manager.importSource(directory.trim(), kind, note.trim() || undefined, inspection.sha256)
    if (install) await manager.install(value.id, value.revision)
    if (mounted.current) { setSelected(value.id); setInspection(undefined) }
  })
  const busy = Boolean(action)
  const pending = snapshot?.pendingOperations || []
  return <section className="external-extensions panel" aria-label="外部扩展与版本管理"><header className="external-extensions-header"><span className="extension-manager-icon"><Package size={22} /></span><div><h2>我的扩展库</h2><p>导入自定义 Plugin、MCP、Skill，保留来源与版本，按需安装和启用。</p></div><div className="extension-header-actions"><Button disabled={busy || loading} onClick={() => { void refresh() }}><RefreshCw size={14} className={loading ? 'spin' : undefined} />刷新</Button><Button variant="primary" disabled={busy} onClick={() => setShowImport(value => !value)}><Import size={14} />{showImport ? '收起导入' : '从目录导入'}</Button></div></header>
    {!native && <p className="extension-info" role="status">浏览器预览未连接本机扩展目录；请在桌面程序中导入、安装和管理版本。</p>}
    {snapshot && <><div className="extension-manager-summary"><span><strong>{new Set(snapshot.versions.map(value => value.id)).size}</strong> 个扩展</span><span><strong>{snapshot.versions.length}</strong> 个已归档版本</span><span><strong>{snapshot.versions.filter(value => value.pendingRestart).length}</strong> 项待重启</span><span className={snapshot.runtimeAvailable ? 'online' : ''}>{snapshot.runtimeAvailable ? '已连接引擎' : '引擎未连接 · 保留本地管理'}</span></div><div className="extension-storage-roots" aria-label="扩展目录">{([{ key: 'sources', title: '自定义源码' }, { key: 'installed', title: '安装版本' }, { key: 'upgrades', title: '升级候选' }] as const).map(root => <button key={root.key} disabled={busy || !snapshot.roots[root.key]} title={snapshot.roots[root.key]} onClick={() => open(snapshot.roots[root.key])}><FolderOpen size={13} /><span>{root.title}</span></button>)}</div></>}
    {showImport && <ExtensionImportPanel kind={kind} directory={directory} note={note} inspection={inspection} error={inspectError} inspecting={inspecting} busy={busy} available={native} onKind={value => { setKind(value); invalidateInspection() }} onDirectory={value => { setDirectory(value); invalidateInspection() }} onNote={setNote} onCheck={() => { void check() }} onImport={install => { void importSource(install) }} />}
    {action && <p className="extension-info" role="status"><LoaderCircle size={14} className="spin" />正在{action}…</p>}{message && <p className="extension-info" role="status">{message}</p>}{error && <p className="extension-error" role="alert">{error}</p>}
    {snapshot?.runtimeError && <p className="extension-info">运行状态暂未核验：{snapshot.runtimeError}</p>}{snapshot && snapshot.conflicts.length > 0 && <section className="extension-conflicts" aria-label="扩展冲突"><strong><ShieldAlert size={15} />需要核对的冲突</strong><ul>{snapshot.conflicts.map((conflict, index) => <li key={index}>{conflict}</li>)}</ul></section>}
    {pending.length > 0 && <section className="extension-pending" aria-label="待核对的扩展操作"><h3>待核对的操作</h3><p>这些操作尚未得到完整确认，先核对回执，避免重复执行。</p>{pending.map(operation => <div key={operation.requestId}><span><strong>{operation.id}</strong><small>{operation.operation}{operation.outcome ? ` · ${operation.outcome}` : ''}</small></span><Button disabled={busy || !snapshot?.runtimeAvailable} onClick={() => { void perform('核对操作', () => manager.reconcile(operation.requestId)) }}>核对回执</Button></div>)}</section>}
    {snapshot ? <ExtensionLibrary snapshot={snapshot} selected={selected} onSelect={setSelected} busy={busy} actions={{ install: version => { void perform('安装版本', () => manager.install(version.id, version.revision)) }, activate: version => { void perform('选择版本', () => manager.activate(version.id, version.revision)) }, enable: version => { void perform(version.enabled ? '停用扩展' : '启用扩展', () => manager.setEnabled(version.id, version.revision, !version.enabled)) }, open, candidate: version => { setUpgrade(version); setUpgradeVersion(''); setUpgradeNote('') } }} /> : loading ? <p className="extension-info" role="status"><LoaderCircle size={14} className="spin" />正在读取本地扩展版本库…</p> : <div className="extension-empty"><Package size={24} /><p>扩展版本库尚未连接，连接桌面服务后刷新即可查看。</p></div>}
    {upgrade && <section className="extension-candidate-form" aria-label="创建升级候选"><h3>{upgrade.name} · 新的升级候选</h3><p>从 {upgrade.version} 的保留源码创建独立目录，当前安装与运行版本保持可追溯。</p><label>候选版本<input aria-label="升级候选版本" disabled={busy} value={upgradeVersion} placeholder="填写新版本，如 1.1.0" onChange={event => setUpgradeVersion(event.target.value)} /></label><label>修改目标<input aria-label="升级候选修改目标" disabled={busy} maxLength={2000} value={upgradeNote} placeholder="这轮准备改进什么" onChange={event => setUpgradeNote(event.target.value)} /></label><div><Button variant="primary" disabled={busy || !upgradeVersion.trim()} onClick={() => { void perform('创建升级候选', async () => { await manager.candidate(upgrade.id, upgrade.revision, upgradeVersion.trim(), upgradeNote.trim()); if (mounted.current) setUpgrade(undefined) }) }}><GitBranch size={14} />创建候选目录</Button><Button disabled={busy} onClick={() => setUpgrade(undefined)}>取消</Button></div></section>}
    {snapshot && snapshot.mcp.length > 0 && <section className="extension-managed-mcp" aria-label="外部 MCP 开关"><header><h3>外部 MCP</h3><p>开关控制保存的启用配置，实际连接状态单独显示。</p></header>{snapshot.mcp.map(server => <div key={server.name}><span><strong>{server.name}</strong><small>{server.connected === true ? '实际已连接' : server.connected === false ? '实际未连接' : '连接状态待核验'}</small></span><button role="switch" aria-checked={server.enabled} aria-label={`${server.name} MCP 开关`} disabled={busy || !snapshot.runtimeAvailable} onClick={() => { void perform(server.enabled ? '关闭 MCP' : '开启 MCP', () => manager.setMcpEnabled(server.name, !server.enabled)) }}>{server.enabled ? '关闭' : '开启'}</button></div>)}</section>}
    {snapshot && snapshot.factory.length > 0 && <details className="extension-factory"><summary>出厂扩展参考 <span>{snapshot.factory.length} 个包</span></summary><p>复制为自定义源码后再修改，保留出厂包与自己的演进版本。</p>{snapshot.factory.map(bundle => <div key={bundle.id}><span><strong>{bundle.name}</strong><small>{bundle.version}</small></span><Button disabled={busy} onClick={() => { void perform('复制出厂扩展源码', async () => { const value = await manager.forkFactory(bundle.id); if (mounted.current) setSelected(value.id) }) }}><GitBranch size={14} />复制为自定义源码</Button></div>)}</details>}
  </section>
}

export function ExtensionImportPanel({ kind, directory, note, inspection, error, inspecting, busy, available, onKind, onDirectory, onNote, onCheck, onImport }: {
  kind: ExtensionKind; directory: string; note: string; inspection?: Inspection; error: string; inspecting: boolean; busy: boolean; available: boolean
  onKind: (kind: ExtensionKind) => void; onDirectory: (directory: string) => void; onNote: (note: string) => void; onCheck: () => void; onImport: (install: boolean) => void
}) {
  return <section className="extension-import-form" aria-label="从目录导入扩展">
    <div><h3>从本地目录导入</h3><p>先检查包信息，再导入为候选；安装和启用由你分别选择。</p></div>
    <div className="extension-import-fields"><label>扩展类型<select aria-label="导入扩展类型" disabled={busy} value={kind} onChange={event => onKind(event.target.value as ExtensionKind)}>{(['plugin', 'mcp', 'skill'] as const).map(value => <option key={value} value={value}>{kindLabels[value]}</option>)}</select></label><label className="extension-directory-input">来源目录<input aria-label="扩展来源目录" disabled={busy} placeholder="填写包含扩展清单或 SKILL.md 的目录" value={directory} onChange={event => onDirectory(event.target.value)} /></label><Button disabled={busy || inspecting || !directory.trim() || !available} onClick={onCheck}>{inspecting ? <LoaderCircle size={14} className="spin" /> : <Search size={14} />}检查目录</Button></div>
    <label className="extension-import-note">本次说明<input aria-label="扩展导入说明" maxLength={2000} disabled={busy} value={note} placeholder="来源、改动或验证说明（可选）" onChange={event => onNote(event.target.value)} /></label>
    {error && <p role="alert" className="extension-error">{error}</p>}{inspection && <InspectionPreview value={inspection} />}
    <div className="extension-import-actions"><Button disabled={busy || !inspection || !available} onClick={() => onImport(false)}>导入候选</Button><Button variant="primary" disabled={busy || !inspection || !available} onClick={() => onImport(true)}>导入并安装</Button><span>安装完成后仍需明确启用；连接引擎后才能安装。</span></div>
  </section>
}

export function InspectionPreview({ value }: { value: Inspection }) {
  // The checked service response contains package metadata only; never render environment or credentials.
  return <div className="extension-inspection" role="status"><CheckCircle2 size={17} /><div><strong>目录检查通过</strong><p>{value.name} · {value.version} · {kindLabels[value.kind]}</p><small>{value.id} · {value.fileCount} 个文件 · {Math.ceil(value.bytes / 1024)} KiB</small><small>依赖状态 {value.dependencyState}{value.license ? ` · 许可证 ${value.license}` : ''}</small>{value.rawSkill && <small>这是独立 SKILL.md 目录，导入时会生成配套扩展清单。</small>}{value.dependencies.length > 0 && <small>依赖 {value.dependencies.join('、')}</small>}{value.lockfiles.length > 0 && <small>依赖锁 {value.lockfiles.join('、')}</small>}</div></div>
}
