import { useCallback, useEffect, useRef, useState } from 'react'
import { bootstrap, call, native } from '@/lib/native'
import { hydrate, initialData, type AppData, type Bootstrap } from '@/model'
import { withWorkNotifications } from '@/features/notifications/work-notifications'
import { withMissionIdentities } from '@/features/mission/agent-center'
import { refreshSnapshot } from '@/lib/viewport-refresh'
import type { SavePhase } from '@/lib/statusbar-model'
import { hasWorkspaceChange } from '@/lib/workspace-change'
import { frontendPathEnvironment, workspaceRoots } from '@/config/path-environment'


/**
 * 工作区状态管理 Hook。
 *
 * 负责加载引导数据并维护当前工作区状态，提供防抖、串行化和冲突检测的持久化能力。
 * 保存失败时会进入阻塞状态以保护未落盘的修改，并支持重试保存、刷新快照以及浏览器预览模式。
 *
 * @returns 工作区状态与操作方法：
 * - `current`：获取当前内存中的工作区数据
 * - `boot`：启动引导信息（路径、版本、引擎状态等）
 * - `data`：当前渲染使用的工作区数据
 * - `update`：函数式更新数据并触发防抖保存
 * - `persist`：更新数据并立即保存，失败时抛出异常
 * - `flush`：立即写入待保存数据，返回是否成功
 * - `refresh`：与后端快照对齐并刷新当前数据
 * - `error` / `saveStatus` / `savePhase` / `lastSavedAt`：错误与保存状态
 * - `clearError` / `reload` / `retrySave`：清除错误、重新加载与重试保存
 * - `initialData`：初始数据
 */
export function useWorkspace() {
  const [boot, setBoot] = useState<Bootstrap>()
  const [data, setData] = useState<AppData>()
  const [error, setError] = useState('')
  const [saveStatus, setSaveStatus] = useState('正在打开')
  const [savePhase, setSavePhase] = useState<SavePhase>('loading')
  const [lastSavedAt, setLastSavedAt] = useState<number>()
  const [retry, setRetry] = useState(0)
  const revision = useRef(0)
  const currentData = useRef<AppData | undefined>(undefined)
  const wanted = useRef<AppData | undefined>(undefined)
  const writing = useRef(false)
  const inFlight = useRef<Promise<boolean> | null>(null)
  const blocked = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refreshing = useRef<Promise<void> | null>(null)

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const previewLayout = 1 as const
        const previewRoots = workspaceRoots(frontendPathEnvironment.previewRoot, previewLayout)
        const result: Bootstrap = native ? await bootstrap() : {
          root: frontendPathEnvironment.previewRoot,
          dataDir: '浏览器本地预览',
          workspaceDir: previewRoots.workspace,
          defaultWorkspaceDir: previewRoots.workspace,
          sceneWorkspacesDir: previewRoots.scenes,
          layoutVersion: previewLayout,
          engineHome: '',
          version: '0.1.1',
          state: JSON.parse(localStorage.getItem('dsh-forge-preview-v1') || 'null'), revision: 0, engine: { status: 'preview' },
        }
        const restored = { ...hydrate(result.state, result.root, result.layoutVersion ?? 1), layoutVersion: result.layoutVersion ?? 1 } as AppData
        if (!active) return
        if (native && JSON.stringify(restored) !== JSON.stringify(result.state)) {
          const saved = await call<{ revision: number }>('save_state', { state: restored, expectedRevision: result.revision })
          result.revision = saved.revision
          result.state = restored
        }
        if (!active) return
        blocked.current = false
        wanted.current = undefined
        revision.current = result.revision
        setBoot(result)
        currentData.current = restored
        setData(restored)
        setError('')
        setSaveStatus(native ? '已保存到本机' : '浏览器预览')
        setSavePhase('saved')
      } catch (e) { if (active) { setError(String(e)); setSavePhase('error') } }
    }
    void load()
    return () => { active = false }
  }, [retry])

  const flush = useCallback((): Promise<boolean> => {
    if (inFlight.current) return inFlight.current
    if (blocked.current) return Promise.resolve(false)
    if (!wanted.current) return Promise.resolve(true)
    writing.current = true
    const job = Promise.resolve().then(async () => { try {
      while (wanted.current) {
        const snapshot: AppData = wanted.current
        setSaveStatus('正在保存')
        setSavePhase('saving')
        if (native) {
          const result = await call<{ revision: number }>('save_state', { state: snapshot, expectedRevision: revision.current })
          revision.current = result.revision
        } else localStorage.setItem('dsh-forge-preview-v1', JSON.stringify(snapshot))
        if (wanted.current === snapshot) wanted.current = undefined
      }
      setSaveStatus(native ? '已保存到本机' : '预览已保存')
      setSavePhase('saved')
      setLastSavedAt(Date.now())
      return true
    } catch (e) {
      blocked.current = true
      setError(`保存失败，当前修改保留在窗口中。${String(e)}`)
      setSaveStatus('保存失败')
      setSavePhase('error')
      return false
    } finally { writing.current = false; inFlight.current = null } })
    inFlight.current = job
    return job
  }, [])

  const update = useCallback((change: (current: AppData) => AppData) => {
    if (!currentData.current) return
    const candidate = change(currentData.current)
    if (!hasWorkspaceChange(currentData.current, candidate)) return
    const changed = withMissionIdentities(currentData.current, candidate)
    const next = withWorkNotifications(currentData.current, changed)
    currentData.current = next
    wanted.current = next
    setData(next)
    if (!blocked.current) { setSaveStatus('待保存'); setSavePhase('pending') }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush() }, 200)
  }, [flush])

  const persist = useCallback(async (change: (current: AppData) => AppData) => {
    update(change)
    if (!await flush()) throw new Error('目标尚未保存，执行已暂停。请先解决保存错误。')
  }, [update, flush])

  const refresh = useCallback((): Promise<void> => {
    if (refreshing.current) return refreshing.current
    const job = refreshSnapshot({
      flush,
      current: () => currentData.current,
      load: async () => {
        if (native) return bootstrap()
        const root = currentData.current?.portableRoot || frontendPathEnvironment.previewRoot
        return { root, revision: 0, state: JSON.parse(localStorage.getItem('dsh-forge-preview-v1') || 'null') }
      },
      apply: snapshot => {
        const restored = { ...hydrate(snapshot.state, snapshot.root, currentData.current?.layoutVersion ?? 1), layoutVersion: currentData.current?.layoutVersion ?? 1 } as AppData
        revision.current = snapshot.revision
        currentData.current = restored
        setData(restored)
      },
    }).finally(() => { refreshing.current = null })
    refreshing.current = job
    return job
  }, [flush])

  useEffect(() => {
    const preventClose = (event: BeforeUnloadEvent) => {
      if (wanted.current || writing.current) {
        event.preventDefault()
        void flush()
      }
    }
    window.addEventListener('beforeunload', preventClose)
    return () => window.removeEventListener('beforeunload', preventClose)
  }, [flush])

  return {
    current: useCallback(() => currentData.current, []),
    boot,
    data,
    update,
    persist,
    flush,
    refresh,
    error,
    saveStatus,
    savePhase,
    lastSavedAt,
    clearError: () => setError(''),
    reload: () => setRetry((value) => value + 1),
    retrySave: () => {
      blocked.current = false
      void flush()
    },
    initialData,
  }
}
