import { useEffect, useRef, useState } from 'react'
import { call, native, rpc } from '@/lib/native'
import { viewDataRefreshEvent } from '@/lib/viewport-refresh'
import type { SessionSnapshot } from '@/lib/statusbar-model'
import { now, uid, type AppData, type EngineStatus, type Mission } from '@/model'
import type { WireEvent } from '@/features/chat/conversation'

export interface EngineSession {
  sessionId: string
  running: boolean
  updatedAt?: number
  cwd?: string
  parentSessionId?: string
  origin?: string
  projections?: { values: Record<string, unknown> }
}
export { missionLabels, modes, missionPrompt, missionOutcome } from './missions'
import { missionOutcome } from './missions'
import { withMissionIdentities } from './agent-center'
import { routeMission } from './mission-routing'
import { programDirectory } from './program-workspace'
import { missionHistory } from './mission-history'
import { resumeMission, missionContent } from './mission-resume'
import { artifactPlan, summarizeChecks, type ArtifactCheck, type Verification } from './verification'
import type { WorkTracking } from './WorkTracking'
import { messageKey } from './work-ledger'
import { sameDirectory } from './scene-sessions'

type Update = (change: (data: AppData) => AppData) => void
export function useOrchestrator(data: AppData | undefined, update: Update, persist: (change: (data: AppData) => AppData) => Promise<void>, engine: EngineStatus, setEngine: (engine: EngineStatus) => void, tracking: WorkTracking) {
  const [sessions, setSessions] = useState<EngineSession[]>([])
  const [sessionSnapshot, setSessionSnapshot] = useState<SessionSnapshot>({ loaded: false, syncing: false })
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const dataRef = useRef(data)
  dataRef.current = data
  const locked = useRef(false)
  const patch = (id: string, values: Partial<Mission>) => update(current => ({ ...current, missions: current.missions.map(item => item.id === id ? { ...item, ...values, updatedAt: now() } : item) }))
  const verify = async (mission: Mission, history: { records: { event: WireEvent }[]; complete: boolean }) => {
    const plan = artifactPlan(mission, history.records, history.complete)
    let verification: Verification
    try {
      const files = plan.candidates.length ? await call<ArtifactCheck[]>('verify_artifacts', { directory: mission.directory, candidates: plan.candidates }) : []
      verification = { ...summarizeChecks(files, plan), checkedAt: now(), sourceEndSeq: plan.sourceEndSeq, files }
    } catch (error) {
      verification = { status: 'error', checkedAt: now(), summary: String(error), sourceEndSeq: plan.sourceEndSeq, files: [] }
    }
    update(current => ({ ...current, missions: current.missions.map(item => item.id === mission.id && item.requestId === mission.requestId ? { ...item, verification, updatedAt: now() } : item) }))
  }

  useEffect(() => {
    if (engine.status !== 'running') { setSessionSnapshot(previous => ({ ...previous, syncing: false })); return }
    let cancelled = false
    let polling = false
    const refresh = async () => {
      if (polling) return
      polling = true
      setSessionSnapshot(previous => ({ ...previous, syncing: true }))
      try {
        const result = await rpc<{ items: EngineSession[] }>('session/list', { _request: {} })
        if (cancelled) return
        setSessions(result.items)
        setSessionSnapshot({ loaded: true, syncing: false, lastSync: Date.now(), generation: engine.generation })
        const missions = dataRef.current?.missions.filter(mission => ['queued', 'starting', 'running', 'input', 'recovering'].includes(mission.status) || (mission.status === 'verify' && !mission.verification)) || []
        const changes = await Promise.all(missions.map(async mission => {
          try {
            const [state, history] = await Promise.all([
              rpc<{ running: boolean; pendingInput: string[]; queue: { rpcId?: string }[] | null }>('session/state', { request: { sessionId: mission.sessionId } }),
              missionHistory(rpc, mission),
            ])
            const outcome = missionOutcome(mission, history.records, state, history.complete)
            if (outcome.status === 'verify' && !mission.verification && !cancelled) await verify(mission, history)
            return { id: mission.id, requestId: mission.requestId, previous: mission.status, ...outcome }
          } catch { return null }
        }))
        if (cancelled) return
        const changed = changes.filter(change => change && change.status !== change.previous)
        if (changed.length) update(current => ({ ...current, missions: current.missions.map(mission => {
          const change = changed.find(item => item?.id === mission.id && item.requestId === mission.requestId)
          return change ? { ...mission, status: change.status, lastError: change.lastError, updatedAt: now() } : mission
        }) }))
        // Delivery uncertainty is visible in the durable ledger. Do not blindly replay
        // accepted inputs because a bounded history or unavailable queue omitted them.
      } catch (error) { if (!cancelled) setSessionSnapshot(previous => ({ ...previous, syncing: false, error: String(error) })) }
      finally { polling = false }
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 4000)
    const reloadData = () => { void refresh() }
    window.addEventListener(viewDataRefreshEvent, reloadData)
    return () => { cancelled = true; clearInterval(timer); window.removeEventListener(viewDataRefreshEvent, reloadData) }
  }, [engine.status, engine.generation, update])

  const execute = async (mission: Mission, resume = false) => {
    mission = dataRef.current?.missions.find(item => item.id === mission.id) || mission
    setSelected(mission.id)
    try {
      patch(mission.id, { status: 'starting', lastError: undefined })
      const status = await call<EngineStatus>('engine_start')
      setEngine(status)
      const known = await rpc<{ items: EngineSession[] }>('session/list', { _request: {} })
      if (known.items.some(item => item.sessionId === mission.sessionId)) {
        const actualDirectory = known.items.find(item => item.sessionId === mission.sessionId)?.cwd
        const binding = tracking.current()?.sceneSessions?.find(b => b.sessionId === mission.sessionId && b.root === tracking.current()?.portableRoot && b.directory === mission.directory && b.status === 'verified')
        if (actualDirectory && !sameDirectory(actualDirectory, binding?.canonicalDirectory || mission.directory)) {
          throw new Error(`此官方会话仍绑定原工作目录 ${actualDirectory}。请在当前场景创建新目标，或进入原会话检查目录。`)
        }
        const [history, state] = await Promise.all([
          missionHistory(rpc, mission),
          rpc<{ running: boolean; pendingInput: string[]; queue: { rpcId?: string }[] | null }>('session/state', { request: { sessionId: mission.sessionId } }),
        ])
        const outcome = missionOutcome(mission, history.records, state, history.complete)
        if (resume && ['error', 'cancelled'].includes(outcome.status)) {
          const projection = await rpc<{ values: Record<string, unknown> } | null>('session/projections', { request: { sessionId: mission.sessionId } })
          const next = resumeMission({ ...mission, ...outcome }, projection?.values.conversationContinuation, uid(), now())
          await persist(current => ({ ...current, missions: current.missions.map(item => item.id === next.id ? next : item) }))
          mission = next
        } else if (!outcome.retry) {
          patch(mission.id, outcome)
          if (outcome.status === 'verify') await verify(mission, history)
          return
        }
      }
      const pendingBinding = tracking.current()?.sceneSessions?.find(b => (b.id === mission.sessionId || b.sessionId === mission.sessionId) && b.root === tracking.current()?.portableRoot && b.status === 'preparing')
      const created = pendingBinding ? await tracking.createSession(mission.sceneId, mission.directory, pendingBinding.id) : known.items.find(item => item.sessionId === mission.sessionId)
        || await tracking.createSession(mission.sceneId, mission.directory, mission.sessionId)
      const active = { ...mission, sessionId: created.sessionId }
      await persist(current => ({ ...current, missions: current.missions.map(item => item.id === mission.id ? { ...item, sessionId: active.sessionId, status: 'queued', updatedAt: now() } : item) }))
      await rpc('session/rename', { request: { sessionId: active.sessionId, title: active.agentName || active.title } }).catch(() => undefined)
      await tracking.send({ id: messageKey(active.sessionId, active.requestId), sessionId: active.sessionId, requestId: active.requestId, sceneId: active.sceneId, text: active.goal, source: 'workbench', phase: 'saved', createdAt: now(), updatedAt: now(), delivery: { method: 'session/prompt', args: { request: { sessionId: active.sessionId, requestId: active.requestId, mode: 'queue', content: missionContent(active), clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } } } })
      patch(mission.id, { status: 'queued' })
    } catch (error) {
      patch(mission.id, { status: 'recovering', lastError: String(error) })
      throw error
    }
  }

  const runExclusive = async (action: () => Promise<void>) => {
    if (!native) throw new Error('请在 DSH Forge 桌面程序中执行目标')
    if (locked.current) throw new Error('正在准备另一个目标，请稍候')
    locked.current = true
    setBusy(true)
    try { await action() } finally { locked.current = false; setBusy(false) }
  }
  const launch = (goal: string, mode: string) => runExclusive(async () => {
    const current = dataRef.current
    if (!current || !goal.trim()) return
    const route = routeMission(current, goal, mode)
    const mission: Mission = { id: uid(), requestId: uid(), sessionId: uid(), title: goal.trim().split('\n')[0].slice(0, 70), goal: goal.trim(), sceneId: route.scene.id, directory: programDirectory(current), mode: route.mode, status: 'queued', createdAt: now(), updatedAt: now() }
    let prepared=mission
    await persist(state => {
      const next=withMissionIdentities(state,{...state,missions:[mission,...state.missions]})
      prepared=next.missions.find(item=>item.id===mission.id)!
      return next
    })
    await execute(prepared)
  })
  return { sessions, sessionSnapshot, selected, select: setSelected, busy, launch, resume: (mission: Mission) => runExclusive(() => execute(mission, true)), recheck: (mission: Mission) => runExclusive(async () => verify(mission, await missionHistory(rpc, mission))) }
}
