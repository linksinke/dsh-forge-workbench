/** Titlebar, remembered close choice and tray exit share a save barrier. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { exit } from '@tauri-apps/api/app'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { native } from '@/lib/native'
import { createCloseCoordinator } from '@/lib/close-coordinator'
import type { CloseBehavior, Theme } from '@/model'

interface Options {
  theme: Theme
  closeBehavior: CloseBehavior
  setCloseBehavior: (behavior: CloseBehavior) => void
  flush: () => Promise<boolean>
}

export function useWindowLifecycle(options: Options) {
  const { theme } = options
  const [promptOpen, setPromptOpen] = useState(false)
  const [remember, setRemember] = useState(true)
  const [closeError, setCloseError] = useState('')
  const latest = useRef(options)
  latest.current = options
  const allowExit = useRef(false)
  const prompting = useRef(false)
  const coordinator = useRef(createCloseCoordinator(() => latest.current.flush()))

  useEffect(() => {
    if (!native) return
    void getCurrentWindow().setTheme(theme === 'light' ? 'light' : 'dark').catch(() => undefined)
  }, [theme])

  const perform = useCallback(async (behavior: CloseBehavior) => {
    if (behavior === 'ask') {
      if (!prompting.current) {
        prompting.current = true
        setRemember(true)
        setPromptOpen(true)
      }
      return
    }
    if (behavior === 'tray') {
      await getCurrentWindow().hide()
    } else {
      allowExit.current = true
      try { await exit(0) } catch (error) { allowExit.current = false; throw error }
    }
    prompting.current = false
    setPromptOpen(false)
  }, [])

  const request = useCallback(async (behavior?: CloseBehavior, persist = false) => {
    setCloseError('')
    try {
      const saved = await coordinator.current.run(
        () => perform(behavior || latest.current.closeBehavior),
        // Remembering the choice is itself a mutation: save it before exiting.
        () => { if (persist && behavior && behavior !== 'ask') latest.current.setCloseBehavior(behavior) },
      )
      if (saved) return
      setCloseError('尚未保存，已取消关闭。请重试保存或导出当前修改。')
    } catch {
      setCloseError('关闭未完成，工作窗口已保留，请重试。')
    }
    // Tray requests may originate while hidden; expose recovery controls.
    await getCurrentWindow().show().catch(() => undefined)
    await getCurrentWindow().setFocus().catch(() => undefined)
  }, [perform])

  useEffect(() => {
    if (!native) return
    let cancelled = false
    const disposers: (() => void)[] = []
    const keep = (dispose: () => void) => { if (cancelled) dispose(); else disposers.push(dispose) }
    void getCurrentWindow().onCloseRequested(event => {
      if (allowExit.current) return
      event.preventDefault()
      void request()
    }).then(keep).catch(() => setCloseError('关闭保护未就绪，请保留窗口并先保存修改。'))
    // Explicit tray quit ignores the titlebar's remembered hide choice.
    void getCurrentWindow().listen('workbench-request-exit', () => { void request('quit') })
      .then(keep).catch(() => setCloseError('托盘退出保护未就绪，请从主窗口保存后关闭。'))
    return () => { cancelled = true; disposers.forEach(dispose => dispose()) }
  }, [request])

  const cancelPrompt = useCallback(() => { prompting.current = false; setPromptOpen(false) }, [])
  const confirmTray = useCallback(() => { void request('tray', remember) }, [request, remember])
  const confirmQuit = useCallback(() => { void request('quit', remember) }, [request, remember])
  return { promptOpen, remember, setRemember, cancelPrompt, confirmTray, confirmQuit, closeError }
}
