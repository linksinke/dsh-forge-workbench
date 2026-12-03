/**
 * 桌面端启动后自动拉起官方 DeepSeek Harness。
 * 客户侧不应先去「设置」点启动；浏览器预览模式无原生能力，跳过。
 */

import { useEffect, useRef } from 'react'
import { call, native } from '@/lib/native'
import type { EngineStatus } from '@/model'

interface Options {
  /** bootstrap 带回的初始引擎状态；未就绪时不抢跑 */
  bootEngine?: EngineStatus
  setEngine: (status: EngineStatus) => void
  /** 启动失败时回写一条可读通知，成功通常静默 */
  report?: (message: string) => void
}


/**
 * 在挂载后触发一次官方引擎自动启动，并把启动状态回写到外部状态容器。
 *
 * 仅在原生环境下、拿到 bootstrap 初始状态且尚未尝试过时执行；若初始状态已为
 * running 则直接跳过。启动期间每 500ms 轮询一次 `engine_status` 作为进度回显，
 * 直到 `engine_start` 结束（成功或失败）为止；失败时通过 report 回写通知。
 *
 * @param options 启动所需配置
 * @param options.bootEngine bootstrap 带回的初始引擎状态，未就绪时不抢跑
 * @param options.setEngine 用于更新引擎状态的 setter
 * @param options.report 启动失败时回写一条可读通知，成功通常静默
 * @returns 无返回值，仅注册副作用
 */
export function useEngineAutostart({
  bootEngine,
  setEngine,
  report,
}: Options) {
  const attempted = useRef(false)

  useEffect(() => {
    if (!native || !bootEngine || attempted.current) return

    // bootstrap 已连上则不必再启；否则发起一次自动启动。
    if (bootEngine.status === 'running') {
      attempted.current = true
      return
    }

    attempted.current = true
    setEngine({
      ...bootEngine,
      status: 'starting',
      message: '正在自动启动官方引擎',
    })

    let settled = false
    const progress = window.setInterval(() => {
      void call<EngineStatus>('engine_status')
        .then(status => { if (!settled) setEngine(status) })
        .catch(() => undefined)
    }, 500)

    void call<EngineStatus>('engine_start')
      .then((status) => {
        setEngine(status)
      })
      .catch((error) => {
        setEngine({
          status: 'error',
          lastError: String(error),
          message: '自动启动失败',
        })
        report?.(`引擎未能自动启动：${error}`)
      })
      .finally(() => {
        settled = true
        window.clearInterval(progress)
      })
  }, [bootEngine, report, setEngine])
}
