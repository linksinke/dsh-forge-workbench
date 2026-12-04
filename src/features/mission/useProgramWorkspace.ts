import { useEffect, useRef, useState } from 'react'
import type { AppData, EngineStatus } from '@/model'
import { native, rpc } from '@/lib/native'
import { programDirectory } from './program-workspace'
import type { WorkspaceView } from './scene-sessions'

/** Register the global root without moving any existing session or restarting the engine. */
export function useProgramWorkspace(data: AppData | undefined, engine: EngineStatus, persist: (fn: (data: AppData) => AppData) => Promise<void>) {
  const current = useRef(data); current.current = data
  const completed = useRef(''), [error, setError] = useState('')
  const directory = data ? programDirectory(data) : ''
  useEffect(() => {
    if (!native || !directory || engine.status !== 'running' || engine.connected === false) return
    const key = JSON.stringify([directory, engine.generation, engine.pid])
    if (completed.current === key) return
    let cancelled = false
    void rpc<{ workspace: WorkspaceView }>('workspace/create', { request: { path: directory } }).then(async ({ workspace }) => {
      if (cancelled || !current.current || programDirectory(current.current) !== directory) return
      await persist(state => programDirectory(state) === directory ? { ...state, programWorkspace: { directory, workspaceId: workspace.workspaceId, canonicalDirectory: workspace.path } } : state)
      if (!cancelled) { completed.current = key; setError('') }
    }).catch(reason => { if (!cancelled) setError(`程序工作区登记失败：${String(reason)}`) })
    return () => { cancelled = true }
  }, [directory, engine.status, engine.connected, engine.generation, engine.pid, persist])
  return error
}
