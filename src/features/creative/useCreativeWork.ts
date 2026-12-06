import { useCallback, useEffect, useRef, useState } from 'react'
import { catalog, creativeMessage, requestId, type CreativeKind, type Work } from './creative-service'
import type { Drawing } from '../../../integrations/creative-mcp/drawing.mjs'

export function useCreativeWork(directory: string, kind: CreativeKind) {
  const [items, setItems] = useState<Work[]>([]), [next, setNext] = useState<string | null>(null)
  const [work, setWork] = useState<Work>(), [error, setError] = useState(''), [status, setStatus] = useState('正在读取作品')
  const [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const current = useRef<Work | undefined>(undefined), selected = useRef(''), generation = useRef(0), mounted = useRef(true)
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), queue = useRef<Promise<unknown>>(Promise.resolve())
  const savedDrafts = useRef(new WeakMap<Work, string>())
  const creation = useRef<{ payload: string; request: string } | undefined>(undefined)
  const recoveryKey = (id: string) => `forge-creative-recovery:${directory}:${id}`
  const publish = (value: Work) => { if (mounted.current && selected.current === value.id) { current.current = value; setWork({ ...value }) } }
  const serial = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const result = queue.current.catch(() => undefined).then(run)
    queue.current = result.catch(() => undefined)
    return result
  }, [])
  const refresh = useCallback(async (after?: string) => {
    const page = await catalog<{ items: Work[]; next: string | null }>(directory, 'list', { kind, ...(after ? { after } : {}) })
    if (mounted.current) { setItems(old => after ? [...old.filter(w => !page.items.some(n => n.id === w.id)), ...page.items] : page.items); setNext(page.next) }
  }, [directory, kind])
  const save = useCallback(() => {
    clearTimeout(pending.current)
    const owner = current.current
    if (!owner || savedDrafts.current.get(owner) === JSON.stringify(owner.draft)) return Promise.resolve()
    const snapshot = structuredClone(owner.draft), request = requestId()
    return serial(async () => {
      if (savedDrafts.current.get(owner) === JSON.stringify(snapshot)) return
      if (mounted.current && selected.current === owner.id) setStatus('正在保存')
      const result = await catalog<{ revision: number }>(directory, 'save', { workId: owner.id, expectedRevision: owner.revision, draft: snapshot }, request)
      owner.revision = result.revision
      savedDrafts.current.set(owner, JSON.stringify(snapshot))
      // An edit that arrived while saving remains dirty and keeps its recovery copy.
      if (JSON.stringify(owner.draft) === JSON.stringify(snapshot)) {
        localStorage.removeItem(recoveryKey(owner.id))
        if (mounted.current && selected.current === owner.id) { setDirty(false); setStatus('已保存') }
      } else {
        localStorage.setItem(recoveryKey(owner.id), JSON.stringify({ revision: owner.revision, draft: owner.draft }))
      }
      publish(owner)
    }).catch(error => { if (mounted.current && selected.current === owner.id) { setError(creativeMessage(error)); setStatus('保存未完成 · 草稿已保留') } throw error })
  }, [directory, serial])
  const select = useCallback(async (id: string, reload = false) => {
    const token = ++generation.current
    if (!reload && current.current && localStorage.getItem(recoveryKey(current.current.id))) await save()
    await queue.current
    if (token !== generation.current) return
    selected.current = id
    if (mounted.current) { setBusy(true); setError(''); setStatus('正在读取作品'); setWork(undefined) }
    try {
      const value = await catalog<Work>(directory, 'get', { workId: id })
      if (token !== generation.current || !mounted.current) return
      let recovered = false
      savedDrafts.current.set(value, JSON.stringify(value.draft))
      const raw = localStorage.getItem(recoveryKey(id))
      if (raw && !reload) {
        const recovery = JSON.parse(raw) as { revision: number; draft: Work['draft'] }
        if (recovery.revision === value.revision) { value.draft = recovery.draft; recovered = true }
        else setError('发现另一份未保存草稿；已载入磁盘版本，可导出恢复草稿后合并。')
      }
      current.current = value; setWork(value); setDirty(recovered); setStatus(recovered ? '已恢复未保存草稿' : '已保存')
      localStorage.setItem(`forge-creative-selected:${directory}:${kind}`, id)
    } catch (reason) { setError(creativeMessage(reason)); throw reason }
    finally { if (token === generation.current && mounted.current) setBusy(false) }
  }, [directory, kind, save])
  const edit = useCallback((draft: Work['draft']) => {
    const owner = current.current
    if (!owner) return
    owner.draft = draft
    try { localStorage.setItem(recoveryKey(owner.id), JSON.stringify({ revision: owner.revision, draft })) }
    catch { setError('恢复副本空间不足，请立即保存或导出源稿。') }
    setDirty(true); setStatus('未保存'); setWork({ ...owner })
    clearTimeout(pending.current)
    pending.current = setTimeout(() => { void save().catch(() => {}) }, 800)
  }, [save])
  const mutate = useCallback(async (action: string, input: Record<string, unknown> = {}, request = requestId()) => {
    await save()
    const owner = current.current
    if (!owner) throw new Error('请先选择作品')
    return serial(async () => {
      const result = await catalog<{ revision: number; versionId?: string }>(directory, action, { ...input, workId: owner.id, expectedRevision: owner.revision }, request)
      owner.revision = result.revision
      const refreshed = await catalog<Work>(directory, 'get', { workId: owner.id })
      // Keep any edits made after the request started.
      refreshed.draft = owner.draft
      Object.assign(owner, refreshed); publish(owner)
      if (localStorage.getItem(recoveryKey(owner.id)) && savedDrafts.current.get(owner) !== JSON.stringify(owner.draft)) localStorage.setItem(recoveryKey(owner.id), JSON.stringify({ revision: owner.revision, draft: owner.draft }))
      await refresh()
      return result
    })
  }, [directory, refresh, save, serial])
  const create = useCallback(async (title: string, mode?: Drawing['mode'] | 'agent') => {
    setBusy(true); setError('')
    try {
      await save()
      const input = { kind, title, ...(kind === 'drawing' ? { mode: mode || 'canvas' } : mode === 'agent' ? { mode: 'agent' } : {}) }
      const payload = JSON.stringify(input)
      if (creation.current?.payload !== payload) creation.current = { payload, request: requestId() }
      const value = await catalog<Work>(directory, 'create', input, creation.current.request)
      await refresh(); await select(value.id)
      creation.current = undefined
    } catch (reason) { setError(creativeMessage(reason)); throw reason }
    finally { setBusy(false) }
  }, [directory, kind, refresh, save, select])
  useEffect(() => {
    mounted.current = true
    void refresh().then(() => {
      const id = localStorage.getItem(`forge-creative-selected:${directory}:${kind}`)
      if (id) return select(id)
      setStatus('新建作品，开始创作')
    }).catch(reason => setError(creativeMessage(reason)))
    return () => { mounted.current = false; generation.current++; clearTimeout(pending.current); void save().catch(() => {}) }
  }, [directory, kind])
  return { work, items, next, error, status, busy, dirty, edit, save, mutate, create, select, refresh, setError }
}
