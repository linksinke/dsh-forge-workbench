import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { call, native } from '@/lib/native'
import { useViewportRefresh } from '@/hooks/useViewportRefresh'
import type { AppData } from '@/model'
import { programDirectory } from '../mission/program-workspace'
import { appendFileEntries, reloadDirectoryEntries, type DirectoryListing, type ReadFile } from './document-library-model'

export interface DocumentFilesApi {
  available: boolean
  browse: (directory: string | null, kind: 'directories' | 'files', offset?: number) => Promise<DirectoryListing>
  select: (directory: string) => Promise<string>
  read: (path: string) => Promise<ReadFile>
  write: (path: string, content: string, expectedRevision?: string) => Promise<{ revision: string }>
}
export const nativeDocumentFiles: DocumentFilesApi = {
  available: native,
  browse: (directory, kind, offset = 0) => call('document_directory_entries', { directory, kind, offset }),
  select: directory => call('select_document_directory', { directory }),
  read: path => call('read_document', { path }),
  write: (path, content, expectedRevision) => call('write_document', { path, content, expectedRevision: expectedRevision || null }),
}
type Change = (data: AppData) => AppData
interface Options { data: AppData; active: boolean; persist: (change: Change) => Promise<void>; report: (text: string) => void; api?: DocumentFilesApi; children: ReactNode }

function useLibrary({ data, active, persist, report, api = nativeDocumentFiles }: Omit<Options, 'children'>) {
  const scene = data.scenes.find(value => value.id === data.sceneId) || data.scenes[0]
  const [directory, setDirectory] = useState(data.documentDirectories?.[scene.id] || programDirectory(data))
  const [folderMode, setFolderMode] = useState(Boolean(data.documentDirectories?.[scene.id]))
  const [listing, setListing] = useState<DirectoryListing>()
  const currentListing = useRef(listing)
  currentListing.current = listing
  const [loading, setLoading] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const sequence = useRef(0)
  const selectingLock = useRef(false)
  const moreLock = useRef(false)
  const currentScene = useRef(scene.id)
  currentScene.current = scene.id
  useEffect(() => { setDirectory(data.documentDirectories?.[scene.id] || programDirectory(data)); setFolderMode(Boolean(data.documentDirectories?.[scene.id])); setListing(undefined) }, [scene.id, data.programWorkspace?.directory])
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useViewportRefresh(refresh)
  useEffect(() => {
    const request = ++sequence.current
    moreLock.current = false
    const previous = currentListing.current?.directory === directory ? currentListing.current : undefined
    if (!previous) setListing(undefined)
    setError('')
    if (!active || !folderMode || !api.available) { setLoading(false); return }
    setLoading(true)
    void reloadDirectoryEntries(api.browse, directory, 'files', previous?.entries.length || 1, () => sequence.current === request).then(value => { if (sequence.current === request) setListing(value) })
      .catch(reason => { if (sequence.current === request) setError(String(reason)) })
      .finally(() => { if (sequence.current === request) setLoading(false) })
    return () => { if (sequence.current === request) sequence.current++ }
  }, [directory, folderMode, active, api, revision])
  const select = async (value: string) => {
    if (selectingLock.current) return
    selectingLock.current = true
    setSelecting(true)
    const sceneId = scene.id
    try {
      const selected = await api.select(value)
      if (currentScene.current !== sceneId) return
      await persist(state => ({ ...state, documentDirectories: { ...state.documentDirectories, [sceneId]: selected } }))
      if (currentScene.current !== sceneId) return
      setDirectory(selected)
      setFolderMode(true)
      refresh()
      return selected
    } catch (reason) { report(`选择目录失败：${String(reason)}`) }
    finally { selectingLock.current = false; setSelecting(false) }
  }
  const loadMore = async () => {
    if (loading || moreLock.current || listing?.nextOffset == null) return
    moreLock.current = true
    setLoading(true)
    const request = sequence.current
    try {
      const next = await api.browse(directory, 'files', listing.nextOffset)
      if (request === sequence.current) setListing(current => current ? { ...next, entries: appendFileEntries(current.entries, next.entries) } : next)
    } catch (reason) { if (request === sequence.current) setError(String(reason)) }
    finally { if (request === sequence.current) { moreLock.current = false; setLoading(false) } }
  }
  return { api, directory, folderMode, listing, loading, selecting, error, refresh, select, loadMore, persist, showWorkbench: useCallback(() => setFolderMode(false), []), showFolder: useCallback(() => setFolderMode(true), []) }
}
type Library = ReturnType<typeof useLibrary>
const Context = createContext<Library | undefined>(undefined)
export function DocumentLibraryProvider({ children, ...options }: Options) {
  return <Context.Provider value={useLibrary(options)}>{children}</Context.Provider>
}
export const useDocumentLibrary = () => useContext(Context)
