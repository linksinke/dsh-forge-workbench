import { useEffect, useRef, useState } from 'react'
import type { AppData, EngineStatus } from '@/model'
import { call, native, rpc } from '@/lib/native'
import { hasRegisteredReports, installFactoryPresets, reportFactFiles, serializeFactoryRegistration, type FactoryContext } from './factory-presets'
import { programDirectory } from '../mission/program-workspace'
import { centerOf } from '../mission/agent-center'
import { reportsToConsole } from '../mission/report-routing'

// Survives StrictMode effect replay; only one initializer can mutate the host at a time.
let installation: Promise<string[]> | undefined
export function useFactoryPresets(data: AppData | undefined, engine: EngineStatus, persist: (fn: (data: AppData) => AppData) => Promise<void>) {
  const latest = useRef(data); latest.current = data
  const [error,setError] = useState('')
  const directory = data ? programDirectory(data) : ''
  useEffect(() => {
    if (!native || !data || engine.status !== 'running' || engine.connected === false) return
    let disposed = false, running = false
    const run = async () => {
      if (running || !latest.current) return
      running = true
      try {
        if (!installation) installation = serializeFactoryRegistration(async () => {
          let snapshot: AppData | undefined
          await persist(source => { snapshot = source; return source })
          if (!snapshot) throw new Error('未能读取已保存的引擎登记状态')
          const context = await call<FactoryContext>('factory_preset_context')
          const result = await installFactoryPresets(snapshot,context,{rpc,save: ledger => persist(state => ({...state,factoryPresets:ledger}))})
          return result.issues
        }).finally(() => { installation = undefined })
        const issues = await installation
        if (!disposed) setError(issues.join('；'))
      } catch { if (!disposed) setError('引擎预设初始化未完成，请检查引擎连接和设置中的登记状态') }
      finally { running = false }
    }
    void run()
    const retry = setInterval(() => { void run() },60000)
    return () => { disposed = true; clearInterval(retry) }
  },[Boolean(data),directory,engine.status,engine.connected,engine.generation,engine.pid,persist])
  return error
}

/** Publish bounded, permitted facts, not another scheduler. Harness owns all task timing. */
export function useReportFacts(data: AppData | undefined) {
  const latest = useRef(data); latest.current = data
  const [error,setError] = useState('')
  const directory = data ? programDirectory(data) : ''
  const enabled = Boolean(data && hasRegisteredReports(data))
  useEffect(() => {
    if (!native || !directory || !enabled) return
    let disposed = false, busy = false, published = ''
    const run = async () => {
      if (busy || !latest.current) return
      busy = true
      try {
        const source = latest.current, center = centerOf(source)
        const signature = JSON.stringify([new Date(Date.now()+8*3600000).toISOString().slice(0,10),source.missions,source.tasks,source.documents.map(doc=>[doc.id,doc.title,doc.updatedAt,doc.exportedPath]),center.receipts.filter(receipt=>reportsToConsole(center,receipt))])
        if (signature === published) return
        for (const file of reportFactFiles(latest.current,new Date().toISOString())) {
          if (disposed) return
          await call('write_document',{path:file.path,content:file.content,expectedRevision:null})
        }
        published = signature
        if (!disposed) setError('')
      } catch { if (!disposed) setError('工作报告事实资料同步失败，定时报告将注明资料缺失；请检查程序工作区是否可写') }
      finally { busy = false }
    }
    void run()
    const timer = setInterval(() => { void run() },300000)
    return () => { disposed = true; clearInterval(timer) }
  },[directory,enabled])
  return error
}
