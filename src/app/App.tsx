/**
 * 工作台壳层：装配布局、页面路由状态与全局快捷键。
 * 页面内容由 features/* 提供；本文件不承载业务面板细节。
 */

import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { CircleHelp, LoaderCircle, X } from 'lucide-react'
import { Button, Field, Modal } from '@/components/ui'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { EngineUiBlockedContext } from '@/features/chat/EngineChat'
import { NotificationCenter } from '@/features/notifications/NotificationCenter'
import { readNotification } from '@/features/notifications/work-notifications'
import { DocumentWorkbench } from '@/features/documents/DocumentWorkbench'
import { CreativeWorkspace } from '@/features/creative/CreativeWorkspace'
import { KnowledgePage } from '@/features/documents/Knowledge'
import { DocumentLibraryProvider } from '@/features/documents/DocumentLibrary'
import { DocumentFileExplorer } from '@/features/documents/DocumentFileExplorer'
import { LearningPage } from '@/features/learning/Learning'
import { ExplorationPage } from '@/features/exploration/ExplorationPage'
import { SelfIterationPage } from '@/features/self-iteration/SelfIterationPage'
import { AiSites } from '@/features/ai-sites/AiSites'
import { type AiSiteId, aiSiteRefreshEvent } from '@/features/ai-sites/ai-sites'
import { MissionControl } from '@/features/mission/MissionControl'
import { BrainWorkbench } from '@/features/mission/BrainWorkbench'
import { WorkConversation } from '@/features/mission/WorkConversation'
import { useOrchestrator } from '@/features/mission/orchestrator'
import { useAgentCollector } from '@/features/mission/useAgentCollector'
import { useWorkTracking, WorkTrackingContext } from '@/features/mission/WorkTracking'
import { useLedgerCollector } from '@/features/mission/useLedgerCollector'
import { useRestartRecovery } from '@/features/mission/useRestartRecovery'
import { useReceiptSpeech } from '@/features/mission/useReceiptSpeech'
import { useWorkReports } from '@/features/reports/useWorkReports'
import { useFactoryPresets } from '@/features/engine-presets/useFactoryPresets'
import { useProgramWorkspace } from '@/features/mission/useProgramWorkspace'
import { workspaceRoots } from '@/config/path-environment'
import { OperationsPage } from '@/features/operations/Operations'
import { WechatWatchProvider } from '@/features/operations/WechatWatch'
import { MessageCenterCollector } from '@/features/operations/MessageCenterCollector'
import { ReviewPage, TasksPage } from '@/features/planning/Planning'
import { SettingsPage, type SettingsSection } from '@/features/system/System'
import { useEngineAutostart } from '@/hooks/useEngineAutostart'
import { useWindowLifecycle } from '@/hooks/useWindowLifecycle'
import { useWorkspace } from '@/hooks/useWorkspace'
import { call, engineStatus, native } from '@/lib/native'
import { exportState } from '@/lib/portable-export'
import { refreshViewport, type ViewportTarget } from '@/lib/viewport-refresh'
import type { StatusPanel } from '@/lib/statusbar-model'
import {
  now,
  pageLabels,
  uid,
  type EngineStatus,
  type Page,
  type WorkNotification,
} from '@/model'
import { ClosePrompt } from './layout/ClosePrompt'
import { CommandPalette, type PaletteItem } from './layout/CommandPalette'
import { isControlPage, showsDocumentExplorer, workingNavigationPages } from './layout/navigation'
import { Sidebar } from './layout/Sidebar'
import { SceneSwitcher } from './layout/SceneSwitcher'
import { WorkspaceStatusBar as StatusBar } from './layout/StatusBar'
import { Topbar } from './layout/Topbar'
import { ViewportMenu } from './layout/ViewportMenu'

export default function App() {
  const workspace = useWorkspace()
  const { boot, data, update, error, saveStatus } = workspace

  const [page, setPage] = useState<Page>('neural')
  const [aiSite, setAiSite] = useState<AiSiteId | null>(null)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [openedSession, setOpenedSession] = useState('')
  const [openedEntity, setOpenedEntity] = useState('')
  const [engine, setEngine] = useState<EngineStatus>({ status: 'stopped' })
  const tracking = useWorkTracking(workspace.current, workspace.persist)
  const control = useOrchestrator(data, update, workspace.persist, engine, setEngine, tracking)
  useAgentCollector(data, control.sessions, engine, update)
  useLedgerCollector(data, control.sessions, openedSession, engine, update)
  const receiptSpeech = useReceiptSpeech(data, update, workspace.persist)
  const factError = useWorkReports(data)
  const presetError = useFactoryPresets(data, engine, workspace.persist)
  const workReportError = [presetError, factError].filter(Boolean).join('；')
  const programWorkspaceError = useProgramWorkspace(data, engine, workspace.persist)
  const [notice, setNotice] = useState('')
  useRestartRecovery(data, control.sessions, control.sessionSnapshot.loaded && control.sessionSnapshot.generation === engine.generation, engine, tracking, setNotice)
  useEffect(() => { if (programWorkspaceError) setNotice(programWorkspaceError) }, [programWorkspaceError])
  const refreshingView = useRef(false)

  // 桌面端进入工作台后自动连接官方引擎，客户无需先去设置里手动启动。
  useEngineAutostart({
    bootEngine: boot?.engine,
    setEngine,
    report: setNotice,
  })

  const [palette, setPalette] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [notificationOrigin, setNotificationOrigin] = useState<'header' | 'footer'>('header')
  const [statusPanel, setStatusPanel] = useState<StatusPanel | null>(null)
  const [query, setQuery] = useState('')
  const [sceneMenu, setSceneMenu] = useState(false)
  const [fileExplorerOpen, setFileExplorerOpen] = useState(true)
  const [newScene, setNewScene] = useState(false)
  const [sceneTitle, setSceneTitle] = useState('')
  const [sceneDirectory, setSceneDirectory] = useState('')

  const scene = data?.scenes.find((item) => item.id === data.sceneId) || data?.scenes[0]
  const controlShell = !aiSite && isControlPage(page)
  const documentExplorer = !aiSite && showsDocumentExplorer(page)

  useEffect(() => {
    if (boot) setEngine(boot.engine)
  }, [boot])

  useEffect(() => {
    if (!native) return
    let disposed = false
    const unlisteners: (() => void)[] = []
    const keep = (off: () => void) => { if (disposed) off(); else unlisteners.push(off) }
    void listen('forge:open-engine-ui', () => { setAiSite(null); setOpenedSession(''); setPage('chat') }).then(keep).catch(error => setNotice(String(error)))
    void listen('forge:engine-ui-search', () => { setPalette(true); setNotificationsOpen(false); setStatusPanel(null) }).then(keep).catch(error => setNotice(String(error)))
    return () => { disposed = true; unlisteners.forEach(off => off()) }
  }, [])

  useEffect(() => {
    if (!native) return
    const refresh = () => {
      void engineStatus().then(setEngine).catch(() => undefined)
    }
    const interval = setInterval(refresh, 4000)
    return () => clearInterval(interval)
  }, [])

  // 设置主题色
  useEffect(() => {
    document.documentElement.dataset.theme = data?.theme || 'dark'
  }, [data?.theme])

  const closeLifecycle = useWindowLifecycle({
    theme: data?.theme || 'dark',
    closeBehavior: data?.closeBehavior || 'ask',
    setCloseBehavior: (behavior) => update((state) => ({ ...state, closeBehavior: behavior })),
    flush: workspace.flush,
  })

  // 快捷键打开命令面板
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPalette((value) => !value)
        setNotificationsOpen(false)
        setStatusPanel(null)
      }
      if (event.key === 'Escape') {
        setPalette(false)
        setSceneMenu(false)
        setNotificationsOpen(false)
        setStatusPanel(null)
        closeLifecycle.cancelPrompt()
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 7000)
    return () => clearTimeout(timer)
  }, [notice])

  if (!data || !boot || !scene) {
    return (
      <div className="boot-screen">
        <div className="brand-mark">F</div>
        <h1>DSH Forge</h1>
        {error ? (
          <>
            <p className="error-text">{error}</p>
            <Button onClick={workspace.reload}>重新打开</Button>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" size={24} />
            <p>正在打开你的工作空间</p>
          </>
        )}
      </div>
    )
  }

  const common = { data, update, report: setNotice }
  const workingNavigation = workingNavigationPages(data, control.sessions)

  const refreshCurrentView = async (target: ViewportTarget = 'main') => {
    if (target === 'ai-site' || (target === 'main' && aiSite)) {
      window.dispatchEvent(new Event(aiSiteRefreshEvent)); return
    }
    if (refreshingView.current) return
    refreshingView.current = true
    try {
      await refreshViewport(target, {
        readWorkspace: workspace.refresh,
        readEngine: async () => { if (native) setEngine(await engineStatus()) },
        publish: event => window.dispatchEvent(new Event(event)),
      })
      setNotice(target === 'main' ? '已重新读取当前视图数据' : target === 'engine' ? '正在重新加载当前对话' : '正在重新加载当前 B 站页面')
    } catch (reason) { setNotice(`刷新未完成：${String(reason)}`) }
    finally { refreshingView.current = false }
  }

  const navigate = (target: Page, entityId = '') => {
    setAiSite(null)
    setStatusPanel(null)
    setNotificationsOpen(false)
    if (target === 'settings') {
      setSettingsSection(entityId === 'voice' || entityId === 'themes' || entityId === 'plugins' || entityId === 'logs' || entityId === 'development' ? entityId : 'general')
    }
    // 设置页可附带 sceneId，用于从指令台跳转并切换场景。
    if (target === 'settings' && data.scenes.some((item) => item.id === entityId)) {
      update((current) => ({ ...current, sceneId: entityId }))
    }
    if (target === 'home' && entityId) control.select(entityId)
    setOpenedEntity(entityId)
    setPage(target)
  }

  const openSession = (id: string) => {
    setAiSite(null)
    setStatusPanel(null)
    setNotificationsOpen(false)
    setOpenedSession(id)
    setPage('chat')
  }

  const openWorkNotification = (item: WorkNotification, markRead = true) => {
    if (markRead) update(state => readNotification(state, item.id))
    const exists = item.kind === 'mission' ? data.missions.some(mission => mission.id === item.entityId) : data.tasks.some(task => task.id === item.entityId)
    if (!exists) { setNotice('原目标或任务已移除，通知记录仍保留'); return }
    navigate(item.kind === 'mission' ? 'home' : 'tasks', item.entityId)
  }
  const toggleNotifications = (origin: 'header' | 'footer') => {
    setNotificationsOpen(value => notificationOrigin === origin ? !value : true)
    setNotificationOrigin(origin)
    setStatusPanel(null)
    setSceneMenu(false)
    setPalette(false)
  }

  const searchItems: PaletteItem[] = [
    ...Object.entries(pageLabels).map(([id, title]) => ({
      id,
      title,
      kind: '页面',
      page: id as Page,
    })),
    ...[
      { id: 'themes', title: '外观主题', kind: '设置', page: 'settings' as Page },
      { id: 'plugins', title: '扩展 · 插件、MCP 与 Skills', kind: '设置', page: 'settings' as Page },
      { id: 'development', title: '扩展开发约定', kind: '设置', page: 'settings' as Page },
    ],
    ...data.documents.map((item) => ({
      id: item.id,
      title: item.title,
      kind: '文档',
      page: 'documents' as Page,
    })),
    ...data.learning.map((item) => ({
      id: item.id,
      title: item.title,
      kind: '学习',
      page: 'learning' as Page,
    })),
    ...(data.explorations || []).map(item => ({ id: item.id, title: item.title, kind: '前沿探索', page: 'exploration' as Page })),
    ...data.tasks.map((item) => ({
      id: item.id,
      title: item.title,
      kind: '任务',
      page: 'tasks' as Page,
    })),
    ...data.operations.customers.map((item) => ({
      id: item.id,
      title: item.name,
      kind: '客户',
      page: 'operations' as Page,
    })),
    ...data.operations.deliveries.map((item) => ({
      id: item.id,
      title: item.title,
      kind: '交付',
      page: 'operations' as Page,
    })),
  ]
    .filter((item) => item.title.toLowerCase().includes(query.toLowerCase()))
    .slice(0, 18)

  const shellClass = [
    'desktop',
    'icon-navigation',
    fileExplorerOpen && documentExplorer ? '' : 'inspector-hidden',
    controlShell ? 'control-shell' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <WorkTrackingContext.Provider value={tracking}>
    <WechatWatchProvider key={boot.root} root={boot.root}>
    <MessageCenterCollector data={data} update={update} report={setNotice}/>
    <DocumentLibraryProvider data={data} active={page === 'documents'} persist={workspace.persist} report={setNotice}>
    <EngineUiBlockedContext.Provider value={palette || newScene || sceneMenu || notificationsOpen || closeLifecycle.promptOpen}>
    <div className={shellClass}>
      <Sidebar
        data={data}
        boot={boot}
        page={page}
        onNavigate={navigate}
        onReorder={navigationOrder => update(state => ({ ...state, navigationOrder }))}
        workingPages={workingNavigation}
      />

      <Topbar
        data={data}
        page={page}
        activeAiSite={aiSite}
        onOpenAiSite={site => { setAiSite(site); setStatusPanel(null); setSceneMenu(false); setNotificationsOpen(false) }}
        notificationControl={<NotificationCenter data={data} open={notificationsOpen} placement={notificationOrigin}
          onToggle={() => toggleNotifications('header')}
          onClose={() => setNotificationsOpen(false)}
          onRead={id => update(state => readNotification(state, id))}
          onOpen={item => openWorkNotification(item)} />}
        sceneSwitcher={
          <SceneSwitcher
            scenes={data.scenes}
            scene={scene}
            open={sceneMenu}
            onToggle={() => { setSceneMenu(value => !value); setNotificationsOpen(false); setStatusPanel(null) }}
            onClose={() => setSceneMenu(false)}
            onSelect={sceneId => update(state => ({ ...state, sceneId }))}
            onCreate={() => setNewScene(true)}
          />
        }
        theme={data.theme}
        onRefreshView={() => { void refreshCurrentView() }}
        onNavigate={navigate}
        onToggleTheme={() =>
          update((state) => ({
            ...state,
            theme: state.theme === 'dark' ? 'light' : 'dark',
          }))
        }
      />

      <main className={`main-area ${aiSite ? 'ai-sites-main' : `${controlShell ? 'control-main' : ''} ${page === 'documents' ? 'documents-main' : ''} ${page === 'knowledge' ? 'knowledge-main' : ''} ${page === 'learning' ? 'learning-main' : ''} ${page === 'chat' ? 'conversation-main' : ''} ${page === 'operations' ? 'operations-main' : ''} ${page === 'tasks' || page === 'review' ? 'planning-main' : ''} ${page === 'blender' || page === 'drawing' ? 'creative-main-area' : ''}`}`} key={aiSite ? 'ai-sites' : page}>
        {closeLifecycle.closeError && <div className="error-banner" role="alert">{closeLifecycle.closeError}</div>}
        {error && (
          <div className="error-banner">
            <span>{error}</span>
            <Button onClick={workspace.retrySave}>重试保存</Button>
            <Button
              onClick={() => {
                void exportState(data, 'dsh-forge-recovery.json')
                  .then((path) => setNotice(`已导出 ${path}`))
                  .catch((reason) => setNotice(String(reason)))
              }}
            >
              导出当前修改
            </Button>
          </div>
        )}

        <ErrorBoundary scope="当前页面">
        {aiSite ? <AiSites site={aiSite} onClose={() => setAiSite(null)} /> : <>
        {page === 'home' && (
          <MissionControl
            data={data}
            engine={engine}
            control={control}
            report={setNotice}
            go={navigate}
            openSession={openSession}
            onImport={(file, sceneId) => {
              const existing = data.documents.find(
                (document) => document.exportedPath === file.path,
              )
              const id = existing?.id || uid()
              update((current) => ({
                ...current,
                documents: [
                  {
                    id,
                    title: file.title,
                    body: file.body,
                    sceneId,
                    updatedAt: now(),
                    exportedPath: file.path,
                    exportedRevision: file.revision,
                  },
                  ...current.documents.filter((document) => document.id !== id),
                ],
              }))
              navigate('documents', id)
            }}
          />
        )}
        {page === 'neural' && (
          <BrainWorkbench
            data={data}
            receiptSpeech={receiptSpeech}
            scene={scene}
            engine={engine}
            sessions={control.sessions}
            sessionSnapshot={control.sessionSnapshot}
            update={update}
            report={setNotice}
            initialSelected={openedEntity}
            initialSessionId={data.workbenchChats?.selections?.brain || ''}
            onSessionChange={id => update(state => ({ ...state, workbenchChats: { bindings: state.workbenchChats?.bindings || [], selections: { ...state.workbenchChats?.selections, brain: id } } }))}
            onOpen={navigate}
          />
        )}
        {page === 'learning' && <LearningPage {...common} persist={workspace.persist} engine={engine} control={control} initialSelected={openedEntity} />}
        {page === 'exploration' && <ExplorationPage {...common} persist={workspace.persist} engine={engine} control={control} initialSelected={openedEntity} onSession={openSession} onBrain={id => { update(state => ({ ...state, workbenchChats: { bindings: state.workbenchChats?.bindings || [], selections: { ...state.workbenchChats?.selections, brain: id } } })); navigate('neural', `session:${id}`) }} />}
        {page === 'self-iteration' && <SelfIterationPage data={data} engine={engine} sessions={control.sessions} report={setNotice} onSession={openSession} />}
        {page === 'documents' && (
          <DocumentWorkbench
            {...common}
            initialSelected={openedEntity}
            workspaceDir={boot.workspaceDir}
            engine={engine}
          />
        )}
        {(page === 'blender' || page === 'drawing') && <CreativeWorkspace data={data} kind={page} engine={engine} onOpen={navigate} report={setNotice} />}
        {page === 'knowledge' && <KnowledgePage {...common} go={navigate} />}
        {page === 'operations' && <OperationsPage {...common} initialSelected={openedEntity} analysisAvailable={native && engine.status === 'running' && engine.connected !== false && !control.busy} onAnalyze={async prompt => { await control.launch(prompt, 'creation'); setNotice('分析任务已提交，请在任务中心或DSH引擎查看结果') }} />}
        {page === 'tasks' && <TasksPage {...common} initialSelected={openedEntity} />}
        {page === 'review' && <ReviewPage {...common} engine={engine} sessionId={data.workbenchChats?.selections?.review || ''} onSessionChange={id => update(state => ({ ...state, workbenchChats: { bindings: state.workbenchChats?.bindings || [], selections: { ...state.workbenchChats?.selections, review: id } } }))} />}
        {page === 'chat' && (
          <WorkConversation
            data={data}
            scene={scene}
            sessionId={openedSession}
            engine={engine}
            sessions={control.sessions}
            sessionSnapshot={control.sessionSnapshot}
            onSessionChange={setOpenedSession}
            report={setNotice}
            onOpen={navigate}
            fullPage
          />
        )}
        {page === 'settings' && (
          <SettingsPage
            {...common}
            boot={boot}
            speech={receiptSpeech}
            persist={workspace.persist}
            reportError={workReportError}
            section={settingsSection}
            onSectionChange={setSettingsSection}
            engine={engine}
            setEngine={setEngine}
          />
        )}
        </>}
        </ErrorBoundary>
      </main>

      {fileExplorerOpen && documentExplorer && <DocumentFileExplorer />}

      <StatusBar
        data={data}
        saveStatus={saveStatus}
        savePhase={workspace.savePhase}
        saveError={error}
        lastSavedAt={workspace.lastSavedAt}
        engine={engine}
        sessions={control.sessions}
        sessionSnapshot={control.sessionSnapshot}
        paths={{ root: boot.root, dataDir: boot.dataDir }}
        panel={statusPanel}
        onPanelChange={panel => { setStatusPanel(panel); if (panel) { setNotificationsOpen(false); setSceneMenu(false); setPalette(false) } }}
        showInspectorToggle={documentExplorer}
        inspectorOpen={fileExplorerOpen}
        inspectorLabel="文件资源管理器"
        onToggleInspector={() => setFileExplorerOpen(value => !value)}
        notificationsOpen={notificationsOpen && notificationOrigin === 'footer'}
        onNotifications={() => toggleNotifications('footer')}
        onOpenSession={openSession}
        onShowBrain={() => navigate('neural')}
        onShowSettings={() => navigate('settings')}
        onShowVoiceSettings={() => navigate('settings', 'voice')}
        speech={receiptSpeech}
        onOpenNotification={item => openWorkNotification(item, false)}
        onRetrySave={workspace.retrySave}
        onExportRecovery={() => { void exportState(data, 'dsh-forge-recovery.json').then(path => setNotice(`已导出 ${path}`)).catch(reason => setNotice(String(reason))) }}
        onOpenDataDirectory={() => { void call('open_path', { path: boot.dataDir }).catch(reason => setNotice(String(reason))) }}
        onRefresh={() => { void refreshCurrentView() }}
      />

      {notice && (
        <div className="toast" role="status">
          <CircleHelp size={17} />
          <span>{notice}</span>
          <button onClick={() => setNotice('')} aria-label="关闭消息">
            <X size={15} />
          </button>
        </div>
      )}

      <ClosePrompt
        open={closeLifecycle.promptOpen}
        remember={closeLifecycle.remember}
        onRememberChange={closeLifecycle.setRemember}
        onTray={closeLifecycle.confirmTray}
        onQuit={closeLifecycle.confirmQuit}
        onCancel={closeLifecycle.cancelPrompt}
      />
      <ViewportMenu onRefresh={target => { void refreshCurrentView(target) }} report={setNotice} />

      {palette && (
        <CommandPalette
          services={{ current: workspace.current, persist: workspace.persist }}
          query={query}
          items={searchItems}
          onQueryChange={setQuery}
          onClose={() => setPalette(false)}
          onSelect={(item) => {
            navigate(item.page, item.kind === '页面' ? '' : item.id)
            setPalette(false)
            setQuery('')
          }}
        />
      )}

      {newScene && (
        <Modal title="创建工作场景" onClose={() => setNewScene(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const id = uid()
              update((state) => ({
                ...state,
                sceneId: id,
                scenes: [
                  ...state.scenes,
                  {
                    id,
                    title: sceneTitle.trim(),
                    description: '自定义工作场景',
                    directory:
                      sceneDirectory.trim() || `${boot.sceneWorkspacesDir || workspaceRoots(boot.root, boot.layoutVersion ?? 1).scenes}\\${id}`,
                    color: '#4f8cff',
                  },
                ],
              }))
              setNewScene(false)
              setSceneTitle('')
              setSceneDirectory('')
            }}
          >
            <Field label="场景名称">
              <input
                required
                autoFocus
                value={sceneTitle}
                onChange={(event) => setSceneTitle(event.target.value)}
                placeholder="例如 内容创作"
              />
            </Field>
            <Field label="工作目录">
              <input
                value={sceneDirectory}
                onChange={(event) => setSceneDirectory(event.target.value)}
                placeholder="留空使用便携目录内的新场景目录"
              />
            </Field>
            <p className="muted">
              场景目录用于该场景的 AI 工作。外部目录需在引擎使用时确认路径有效。
            </p>
            <div className="modal-actions">
              <Button onClick={() => setNewScene(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={!sceneTitle.trim()}>
                创建场景
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
    </EngineUiBlockedContext.Provider>
    </DocumentLibraryProvider>
    </WechatWatchProvider>
    </WorkTrackingContext.Provider>
  )
}
