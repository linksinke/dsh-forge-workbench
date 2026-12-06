import { useEffect, useState } from 'react'
import { Archive, Bug, Check, CircleStop, Code2, Copy, Database, Download, FolderOpen, HardDrive, Layers3, LoaderCircle, Minimize2, Moon, Palette, Play, PlugZap, Power, RefreshCw, Save, Settings, ShieldCheck, SlidersHorizontal, Sun, Terminal, Volume2 } from 'lucide-react'
import { Button, Field, OpenFolder } from '@/components/ui'
import { call } from '@/lib/native'
import { exportState } from '@/lib/portable-export'
import type { AppData, Bootstrap, EngineStatus, LogChannelPolicy, LogStatus } from '@/model'
import { EngineExtensions } from './EngineExtensions'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'
import { centerOf, type VoiceScope, type VoiceSettings } from '@/features/mission/agent-center'
import type { ReceiptSpeechControl } from '@/features/mission/useReceiptSpeech'
import { ProgramWorkspacePanel } from './ProgramWorkspacePanel'
import { WorkReportSettings } from '../reports/WorkReportSettings'
import { RestartRecoverySettings } from '../mission/RestartRecoverySettings'
import { programDirectory } from '../mission/program-workspace'

interface Props { data: AppData; update: (fn: (s: AppData) => AppData) => void; report: (s: string) => void }
export type SettingsSection = 'general' | 'reports' | 'voice' | 'themes' | 'plugins' | 'logs' | 'development'
const settingsSections = [
  { id: 'general', title: '常规设置', description: '运行、目录与关闭行为', icon: SlidersHorizontal },
  { id: 'reports', title: '报告与上报', description: '工作总结与对话报告机制', icon: Archive },
  { id: 'voice', title: '语音播报', description: '触发范围、声音与防打扰', icon: Volume2 },
  { id: 'themes', title: '外观主题', description: '工作台配色与界面风格', icon: Palette },
  { id: 'plugins', title: '引擎与扩展', description: '自定义扩展、版本与运行状态', icon: PlugZap },
  { id: 'logs', title: '日志与存储', description: '占用、归档与诊断时段', icon: HardDrive },
  { id: 'development', title: '开发约定', description: '能力接入和版本规范', icon: Code2 },
] as const

function VoiceSettingsPanel({data,update,report,speech}:{data:AppData;update:Props['update'];report:Props['report'];speech?:ReceiptSpeechControl}) {
  const voice=centerOf(data).voice
  const change=(patch:Partial<VoiceSettings>)=>update(state=>{const center=centerOf(state);return {...state,agentCenter:{...center,voice:{...center.voice,...patch}}}})
  const range=(label:keyof Pick<VoiceSettings,'rate'|'pitch'|'volume'|'cooldownSeconds'>,title:string,min:number,max:number,step:number,format:(value:number)=>string)=><label className="voice-range"><span><strong>{title}</strong><output>{format(voice[label])}</output></span><input type="range" min={min} max={max} step={step} value={voice[label]} onChange={event=>change({[label]:Number(event.target.value)})}/></label>
  return <>
    <section className="settings-card">
      <header className="settings-card-head"><Volume2 size={20}/><div><h2>播报策略</h2><p>只提醒需要注意的结果，普通过程保持安静</p></div><span className={`settings-status ${voice.enabled&&speech?.available?'online':''}`}><i/>{!voice.enabled?'已关闭':speech?.speaking?'播报中':speech?.available?'已就绪':'不可用'}</span></header>
      <div className="settings-card-body voice-settings-body">
        <label className="voice-toggle"><input type="checkbox" checked={voice.enabled} onChange={event=>{change({enabled:event.target.checked});if(!event.target.checked)speech?.stop()}}/><span><strong>启用语音播报</strong><small>完成任务、核验结果和重要异常到达时及时提醒</small></span></label>
        <Field label="播报范围"><select value={voice.scope} onChange={event=>change({scope:event.target.value as VoiceScope})}><option value="important">仅重要消息</option><option value="completed">完成与重要消息（推荐）</option><option value="all">节点结束、完成与重要消息</option></select></Field>
        <p className="muted">相近消息会合并成一段；普通进度、工具调用和历史消息不会播报，失败记录也不会自动重播。</p>
      </div>
    </section>
    <section className="settings-card">
      <header className="settings-card-head"><Volume2 size={20}/><div><h2>声音模型</h2><p>使用 Windows / WebView 提供的系统语音</p></div></header>
      <div className="settings-card-body voice-settings-body">
        <Field label="声音"><select value={voice.voiceURI} onChange={event=>change({voiceURI:event.target.value})}><option value="">自动选择中文系统语音</option>{speech?.voices.map(item=><option value={item.id} key={item.id}>{item.name} · {item.lang}{item.local?' · 本机':''}</option>)}</select></Field>
        <div className="voice-range-grid">{range('rate','语速',.5,2,.05,value=>`${value.toFixed(2)}×`)}{range('pitch','音调',.5,2,.05,value=>value.toFixed(2))}{range('volume','音量',0,1,.05,value=>`${Math.round(value*100)}%`)}{range('cooldownSeconds','播报冷却',0,60,1,value=>`${value} 秒`)}</div>
        <div className="settings-actions"><Button disabled={!speech?.available||speech?.speaking} onClick={()=>{void speech?.test().then(()=>report('试听完成')).catch(reason=>report(`试听失败：${String(reason)}`))}}><Volume2 size={15}/>试听</Button>{voice.enabled&&<Button variant="ghost" onClick={()=>speech?.armed?speech.stop():speech?.arm()}>{speech?.armed?'暂停本次播报':'恢复本次播报'}</Button>}</div>
        <div className="info-strip"><ShieldCheck size={16}/><span>当前调用系统提供的语音，应用未配置第三方TTS接口；离线能力取决于所选声音。后续接入云端模型时会单独显示服务商与数据范围。</span></div>
        {!speech?.available&&<p className="muted" role="status">当前环境没有返回可用声音；桌面端可在 Windows 的“时间和语言 &gt; 语音”中安装语音包。</p>}
        {speech?.error&&<p className="error-text" role="status">{speech.error}</p>}
      </div>
    </section>
  </>
}

const logChannels = [
  { id: 'runtime', title: '运行日志', text: '性能、启动与受控调用结果', icon: Terminal, maxDays: 14, maxMib: 256 },
  { id: 'audit', title: '审计日志', text: '日志策略与能力边界变更', icon: Database, maxDays: 90, maxMib: 128 },
  { id: 'safety', title: '安全日志', text: '维护、拒绝与可靠性状态', icon: ShieldCheck, maxDays: 30, maxMib: 32 },
] as const

const formatBytes = (value: number) => {
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value ? 1 : 0)} KiB`
  return `${(value / 1024 / 1024).toFixed(1)} MiB`
}

function LogManagementPanel({ report }: { report: Props['report'] }) {
  const [status, setStatus] = useState<LogStatus>()
  const [draft, setDraft] = useState<LogStatus['policy']>()
  const [busy, setBusy] = useState(false)

  const load = () => call<LogStatus>('log_status')
    .then(result => { setStatus(result); setDraft(result.policy) })
    .catch(error => report(`日志状态读取失败：${String(error)}`))

  useEffect(() => { void load() }, [])

  const run = async (task: () => Promise<LogStatus>, message: string) => {
    setBusy(true)
    try {
      const result = await task()
      setStatus(result)
      setDraft(result.policy)
      report(message)
    } catch (error) {
      report(String(error))
    } finally {
      setBusy(false)
    }
  }

  const updateChannel = (id: keyof LogStatus['policy'], patch: Partial<LogChannelPolicy>) => {
    setDraft(current => current ? { ...current, [id]: { ...current[id], ...patch } } : current)
  }

  if (!status || !draft) {
    return <section className="settings-card"><div className="settings-card-body settings-loading"><LoaderCircle size={17} className="spin"/>正在读取日志存储状态</div></section>
  }

  const save = (temporaryDebug?: boolean) => call<LogStatus>('log_update_policy', {
    policy: { ...draft, ...(temporaryDebug === undefined ? {} : { temporaryDebug }) },
  })

  return <>
    <section className="settings-card">
      <header className="settings-card-head"><HardDrive size={20}/><div><h2>本地日志存储</h2><p>{status.fileCount} 个文件 · {formatBytes(status.totalBytes)}</p></div><span className={`settings-status ${status.writeFailures === 0 ? 'online' : ''}`}><i/>{status.writeFailures === 0 ? '写入正常' : `${status.writeFailures} 次写入失败`}</span></header>
      <div className="settings-card-body">
        <div className="log-summary-grid">
          {logChannels.map(channel => {
            const Icon = channel.icon
            const current = status[channel.id]
            return <div className="log-summary" key={channel.id}><Icon size={17}/><div><strong>{channel.title}</strong><span>{formatBytes(current.totalBytes)} · {current.fileCount} 个文件</span></div></div>
          })}
        </div>
        <div className="settings-actions">
          <Button onClick={() => void call('open_path', { path: status.rootDir }).catch(error => report(String(error)))}><FolderOpen size={15}/>打开日志目录</Button>
          <Button disabled={busy} onClick={() => void run(() => call<LogStatus>('log_cleanup'), '日志归档与容量整理已完成')}>{busy ? <LoaderCircle size={15} className="spin"/> : <Archive size={15}/>}立即整理</Button>
          <Button variant="ghost" disabled={busy} onClick={() => void load()}><RefreshCw size={15}/>刷新占用</Button>
        </div>
        <p className="muted">最近整理：{status.lastMaintenance ? new Date(status.lastMaintenance).toLocaleString('zh-CN') : '尚未执行'}；被拒绝事件 {status.rejectedEvents} 个。</p>
      </div>
    </section>

    <section className="settings-card">
      <header className="settings-card-head"><Archive size={20}/><div><h2>保留与容量</h2><p>按自然日归档，超过期限或容量时从最旧文件开始整理</p></div></header>
      <div className="settings-card-body log-policy-list">
        {logChannels.map(channel => {
          const Icon = channel.icon
          const value = draft[channel.id]
          const current = status[channel.id]
          return <div className="log-policy-row" key={channel.id}>
            <div className="log-policy-title"><Icon size={17}/><span><strong>{channel.title}</strong><small>{channel.text}{current.oldestDate ? ` · 最早 ${current.oldestDate}` : ''}</small></span></div>
            <label className="log-switch"><input type="checkbox" checked={value.enabled} onChange={event => updateChannel(channel.id, { enabled: event.target.checked })}/><span>{value.enabled ? '启用' : '关闭'}</span></label>
            <label><span>保留天数</span><input type="number" min={1} max={channel.maxDays} value={value.retentionDays} onChange={event => updateChannel(channel.id, { retentionDays: Number(event.target.value) })}/></label>
            <label><span>容量上限</span><div className="log-number"><input type="number" min={channel.id === 'runtime' ? 16 : channel.id === 'audit' ? 8 : 4} max={channel.maxMib} value={value.maxTotalMib} onChange={event => updateChannel(channel.id, { maxTotalMib: Number(event.target.value) })}/><em>MiB</em></div></label>
          </div>
        })}
        <div className="settings-actions"><Button variant="primary" disabled={busy} onClick={() => void run(() => save(), '日志存储策略已保存')}><Save size={15}/>保存策略</Button></div>
      </div>
    </section>

    <section className="settings-card">
      <header className="settings-card-head"><Bug size={20}/><div><h2>临时调试</h2><p>使用同一字段白名单，最长 30 分钟后自动关闭</p></div><span className={`settings-status ${status.debugActive ? 'busy' : ''}`}><i/>{status.debugActive ? '调试时段内' : '未开启'}</span></header>
      <div className="settings-card-body">
        <div className="settings-actions"><Button disabled={busy} variant={status.debugActive ? 'default' : 'primary'} onClick={() => void run(() => save(!status.debugActive), status.debugActive ? '临时调试已关闭' : '临时调试已开启 30 分钟')}><Bug size={15}/>{status.debugActive ? '关闭临时调试' : '开启 30 分钟调试'}</Button></div>
        {status.debugUntil && <p className="muted">自动关闭时间：{new Date(status.debugUntil).toLocaleString('zh-CN')}</p>}
      </div>
    </section>
  </>
}

function SettingsExtensions({ data, update, report, engine, tab }: Props & { engine: EngineStatus; tab: 'themes' | 'plugins' | 'development' }) {
  return <>{tab === 'themes' && <div className="theme-grid">{([{ id: 'dark', title: '夜晚 · 星空', text: '深空指令台，星图、流星与玻璃壳层', icon: <Moon size={18} /> }, { id: 'light', title: '白天 · 海洋', text: '阳光下的清透海洋，薄膜泡泡与流动光影', icon: <Sun size={18} /> }] as const).map(theme => <button className={`theme-card ${data.theme === theme.id ? 'selected' : ''}`} key={theme.id} onClick={() => update(s => ({ ...s, theme: theme.id }))}><div className={`theme-preview ${theme.id}`}><div className="preview-sidebar" /><div className="preview-content"><div /><div /><div /></div></div><div className="theme-description">{theme.icon}<div><strong>{theme.title}</strong><small>{theme.text}</small></div>{data.theme === theme.id && <Check size={18} />}</div></button>)}</div>}{tab === 'plugins' && <EngineExtensions running={engine.status === 'running'} directory={data.scenes.find(scene => scene.id === data.sceneId)?.directory} report={report} />}{tab === 'development' && <div className="panel prose"><h2>扩展开发的共同约定</h2><p>官方引擎独立更新。客户端通过版本化 Adapter、原生插件、MCP、Skills 和独立服务增加能力。</p><h3>先定义一个可验证的能力</h3><p>声明输入、输出、执行范围、权限、失败状态和产物。工具返回带来源的结果，任务可以检查完成条件。</p><h3>包与数据各自版本化</h3><p>插件 manifest、主题 schema 和应用数据分别管理版本。升级保留用户设置，兼容补丁记录上游版本、原因、验证和撤销条件。</p><h3>从实际工作形成改进</h3><p>观察运行证据，提出候选改进，验证效果后采用。详细接口与发布约定已写入分析目录的方案 12。</p><Button disabled={!data.selfIteration?.project?.design} title={data.selfIteration?.project?.design || '先在自我研发中绑定设计工程'} onClick={() => { const path = data.selfIteration?.project?.design; if (path) void call('open_path', { path }).catch(e => report(String(e))) }}><FolderOpen size={15} />打开设计文档目录</Button>{!data.selfIteration?.project?.design && <p className="muted">先在自我研发中绑定设计工程，再从这里打开。</p>}</div>}</>
}

/**
 * 设置集中常规、主题、原生扩展与开发约定。
 * 避免旧版「左说明 + 右内容」双栏把长路径挤碎。
 */
export function SettingsPage({
  data,
  update,
  report,
  boot,
  engine,
  setEngine,
  section: tab,
  onSectionChange: setTab,
  speech,
  persist,
  reportError,
}: Props & {
  persist: (fn: (data: AppData) => AppData) => Promise<void>
  reportError?: string
  boot: Bootstrap
  engine: EngineStatus
  setEngine: (status: EngineStatus) => void
  section: SettingsSection
  onSectionChange: (section: SettingsSection) => void
  speech?: ReceiptSpeechControl
}) {
  const [busy, setBusy] = useState(false)
  const [diagnostic, setDiagnostic] = useState<unknown>()
  useViewportRefresh(() => {
    if (diagnostic) void call('diagnostics').then(setDiagnostic).catch(error => report(String(error)))
  })
  const [directory, setDirectory] = useState(
    data.scenes.find((item) => item.id === data.sceneId)?.directory || '',
  )
  const scene = data.scenes.find((item) => item.id === data.sceneId)
  const running = engine.status === 'running'
  const starting = engine.status === 'starting'
  const activeSection = settingsSections.find(item => item.id === tab) || settingsSections[0]
  const ActiveSectionIcon = activeSection.icon

  useEffect(() => {
    setDirectory(scene?.directory || '')
  }, [scene?.id, scene?.directory])

  const action = async (command: string) => {
    setBusy(true)
    try {
      const result = await call<EngineStatus>(command)
      setEngine(result)
      report(command === 'engine_start' ? '官方引擎已启动' : '引擎已停止')
    } catch (error) {
      report(String(error))
    } finally {
      setBusy(false)
    }
  }

  const saveSceneDirectory = () => {
    if (!/^[A-Za-z]:[\\/]/.test(directory) || directory.toUpperCase().startsWith('C:')) {
      report('请输入 D 盘或其他数据盘的绝对路径')
      return
    }
    update((state) => ({
      ...state,
      scenes: state.scenes.map((item) =>
        item.id === state.sceneId ? { ...item, directory } : item,
      ),
    }))
    report('场景工作目录已保存')
  }

  const paths = [
    { title: '程序根目录', value: boot.root },
    { title: '程序数据', value: boot.dataDir },
    { title: 'AI 默认工作目录', value: programDirectory(data) },
    { title: '引擎数据', value: boot.engineHome },
  ]

  return (
    <div className="page settings-page">
      <aside className="settings-navigation">
        <header>
          <span className="settings-navigation-icon"><Settings size={19} /></span>
          <div>
            <h1>设置</h1>
            <p>工作台偏好与运行环境</p>
          </div>
        </header>
        <nav role="tablist" aria-label="设置分类" aria-orientation="vertical">
          {settingsSections.map(item => {
            const Icon = item.icon
            return (
              <button
                id={`settings-tab-${item.id}`}
                key={item.id}
                role="tab"
                aria-controls="settings-panel"
                aria-selected={tab === item.id}
                className={tab === item.id ? 'active' : ''}
                onClick={() => setTab(item.id)}
              >
                <Icon size={17} />
                <span><strong>{item.title}</strong><small>{item.description}</small></span>
              </button>
            )
          })}
        </nav>
      </aside>

      <section
        id="settings-panel"
        className="settings-workspace"
        role="tabpanel"
        aria-labelledby={`settings-tab-${tab}`}
      >
        <header className="settings-workspace-head">
          <ActiveSectionIcon size={20} />
          <div>
            <h2>{activeSection.title}</h2>
            <p>{activeSection.description}</p>
          </div>
        </header>
        <div className="settings-workspace-body">
        {tab === 'general' ? <>
      <ProgramWorkspacePanel data={data} persist={persist} engine={engine} report={report}/>
      <section className="settings-card">
        <header className="settings-card-head">
          <Terminal size={20} />
          <div>
            <h2>DeepSeek Harness</h2>
            <p>官方执行引擎 · 0.2.3-alpha.3</p>
          </div>
          <span className={`settings-status ${running ? 'online' : starting ? 'busy' : ''}`}>
            <i />
            {running ? '已连接' : starting ? '启动中' : engine.status === 'error' ? '异常' : '未启动'}
          </span>
        </header>

        <div className="settings-card-body">
          <p className="settings-lead">
            打开工作台时会自动启动官方引擎。
            {running && engine.pid ? ` 当前 PID ${engine.pid}。` : ''}
            {(engine.lastError || engine.message) ? ` ${engine.lastError || engine.message}` : ''}
          </p>
          <div className="settings-actions">
            <Button
              onClick={() => {
                void action('engine_start')
              }}
              disabled={busy || running || starting}
              variant={running ? 'default' : 'primary'}
            >
              {busy || starting ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}
              {starting ? '启动中' : '启动'}
            </Button>
            <Button
              onClick={() => {
                void action('engine_stop')
              }}
              disabled={busy || !running}
            >
              <CircleStop size={15} />
              停止
            </Button>
          </div>
          <p className="muted">模型、插件、MCP 与 Skills 在内嵌的 DSH 页面配置。</p>
        </div>
      </section>

      <RestartRecoverySettings data={data} persist={persist} report={report}/>
      <section className="settings-card">
        <header className="settings-card-head">
          <FolderOpen size={20} />
          <div>
            <h2>便携数据</h2>
            <p>程序、数据与工作内容的落点</p>
          </div>
        </header>
        <div className="settings-card-body">
          <div className="settings-path-list">
            {paths.map((item) => (
              <div className="settings-path-row" key={item.title}>
                <div>
                  <strong>{item.title}</strong>
                  <code title={item.value}>{item.value}</code>
                </div>
                <OpenFolder path={item.value} report={report} />
              </div>
            ))}
          </div>
          <div className="info-strip">
            <ShieldCheck size={16} />
            <span>WebView、日志、引擎、浏览器和临时文件使用程序旁的 data 目录。</span>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <header className="settings-card-head">
          <Layers3 size={20} />
          <div>
            <h2>当前场景</h2>
            <p>{scene?.title || '未选择场景'}</p>
          </div>
        </header>
        <div className="settings-card-body">
          <Field label="场景工作目录">
            <div className="row">
              <input value={directory} onChange={(event) => setDirectory(event.target.value)} />
              <Button onClick={saveSceneDirectory}>保存目录</Button>
            </div>
          </Field>
          <p className="muted">此处保留场景分类目录设置；新会话统一使用程序工作区。已有会话与资料目录保持原绑定。</p>
        </div>
      </section>

      <section className="settings-card">
        <header className="settings-card-head">
          {data.closeBehavior === 'tray' ? <Minimize2 size={20} /> : <Power size={20} />}
          <div>
            <h2>关闭行为</h2>
            <p>
              {data.closeBehavior === 'ask'
                ? '点击关闭时询问：最小化到托盘或退出'
                : data.closeBehavior === 'tray'
                  ? '已记住：关闭时最小化到托盘'
                  : '已记住：关闭时退出程序'}
            </p>
          </div>
        </header>
        <div className="settings-card-body">
          <div className="settings-actions">
            <Button
              variant={data.closeBehavior === 'ask' ? 'primary' : 'default'}
              onClick={() => {
                update((state) => ({ ...state, closeBehavior: 'ask' }))
                report('关闭时将重新询问')
              }}
            >
              每次询问
            </Button>
            <Button
              variant={data.closeBehavior === 'tray' ? 'primary' : 'default'}
              onClick={() => {
                update((state) => ({ ...state, closeBehavior: 'tray' }))
                report('关闭窗口将最小化到托盘')
              }}
            >
              <Minimize2 size={15} />
              关闭到托盘
            </Button>
            <Button
              variant={data.closeBehavior === 'quit' ? 'primary' : 'default'}
              onClick={() => {
                update((state) => ({ ...state, closeBehavior: 'quit' }))
                report('关闭窗口将退出程序')
              }}
            >
              <Power size={15} />
              直接退出
            </Button>
          </div>
          <p className="muted">托盘图标可重新打开窗口；退出会停止官方引擎。</p>
        </div>
      </section>

      <section className="settings-card">
        <header className="settings-card-head">
          <Settings size={20} />
          <div>
            <h2>维护与诊断</h2>
            <p>检查运行环境与导出本地状态</p>
          </div>
        </header>
        <div className="settings-card-body">
          <div className="settings-actions">
            <Button
              onClick={() => {
                void call('diagnostics')
                  .then(setDiagnostic)
                  .catch((error) => report(String(error)))
              }}
            >
              <RefreshCw size={15} />
              收集诊断
            </Button>
            <Button
              onClick={() => {
                void exportState(
                  data,
                  `dsh-forge-state-${new Date().toISOString().slice(0, 10)}`,
                )
                  .then((path) => report(path ? `已导出到 ${path}` : '已导出'))
                  .catch((error) => report(String(error)))
              }}
            >
              <Download size={15} />
              导出工作台数据
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                void navigator.clipboard
                  .writeText(boot.root)
                  .then(() => report('路径已复制'))
                  .catch((error) => report(String(error)))
              }}
            >
              <Copy size={15} />
              复制根目录
            </Button>
          </div>
          {diagnostic !== undefined && (
            <pre className="diagnostic">{JSON.stringify(diagnostic, null, 2)}</pre>
          )}
        </div>
      </section>
        </> : tab === 'reports' ? <WorkReportSettings data={data} update={update} persist={persist} report={report} schedulerError={reportError} connected={engine.status === 'running' && engine.connected !== false}/> : tab === 'voice' ? <VoiceSettingsPanel data={data} update={update} report={report} speech={speech}/> : tab === 'logs' ? <LogManagementPanel report={report}/> : <SettingsExtensions data={data} update={update} report={report} engine={engine} tab={tab} />}
        </div>
      </section>
    </div>
  )
}
