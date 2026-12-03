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


/**
 * 统一管理窗口关闭生命周期的 React Hook。
 *
 * 将标题栏关闭、记住的关闭选项与托盘退出收敛到同一个保存屏障：
 * 关闭前先执行保存，保存失败或未完成时取消关闭并保留工作窗口；
 * 同时负责同步原生窗口主题、维护关闭确认弹窗状态并输出关闭错误提示。
 *
 * @param options 窗口生命周期配置
 * @param options.theme 当前主题，用于同步原生窗口的明暗外观
 * @param options.closeBehavior 当前持久化的默认关闭行为
 * @param options.setCloseBehavior 持久化用户勾选“记住选择”后的关闭行为
 * @param options.flush 关闭前的保存动作，返回是否保存成功
 * @returns promptOpen 关闭确认弹窗是否可见
 * @returns remember 弹窗中“记住选择”是否勾选
 * @returns setRemember 更新“记住选择”的勾选状态
 * @returns cancelPrompt 取消本次关闭并收起弹窗
 * @returns confirmTray 确认最小化到托盘
 * @returns confirmQuit 确认退出应用
 * @returns closeError 关闭流程的错误提示文案，空字符串表示无错误
 */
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
