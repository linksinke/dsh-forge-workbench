interface Clock {
  frame: (callback: () => void) => number
  cancelFrame: (id: number) => void
  delay: (callback: () => void, ms: number) => number
  cancelDelay: (id: number) => void
}


/**
 * 创建原生宿主窗口位置同步控制器。
 *
 * 在动画帧中读取最新几何并串行发送给原生宿主，仅确认成功的落位结果；
 * 新几何信息总是取代尚未发送的旧请求，失败时按 150ms/300ms 退避重测（最多重试 2 次）。
 *
 * @param options - 放置行为配置。
 * @param options.read - 读取当前几何信息，返回待发送请求及去重键 key。
 * @param options.send - 将请求发送给原生宿主，返回异步结果。
 * @param options.success - 落位成功回调，接收原生返回结果。
 * @param options.failure - 落位失败回调，接收错误对象。
 * @param clock - 时钟抽象，默认使用 requestAnimationFrame 与 setTimeout，便于测试注入。
 * @returns 控制器对象：place() 立即重新测量并放置（重置失败计数）；
 *          recover() 延迟 120ms 后递增修订号并强制重新落位（原生移动后即使 CSS 边界未变也需要新的放置）；
 *          dispose() 标记释放并取消所有未完成的帧回调与定时器。
 */
export function createNativeHostPlacement<T, R>(options: {
  read: () => { request: T; key: string }
  send: (request: T) => Promise<R>
  success: (result: R) => void
  failure: (error: unknown) => void
}, clock: Clock = {
  frame: callback => requestAnimationFrame(callback), cancelFrame: id => cancelAnimationFrame(id),
  delay: (callback, ms) => window.setTimeout(callback, ms), cancelDelay: id => clearTimeout(id),
}) {
  let disposed = false, frame = 0, timer = 0, settle = 0, busy = false, revision = 0, failures = 0
  let acknowledged = ''
  let pending: { request: T; key: string } | undefined
  const drain = async () => {
    if (busy) return
    busy = true
    while (pending && !disposed) {
      const next = pending
      pending = undefined
      if (next.key === acknowledged) continue
      try {
        const result = await options.send(next.request)
        if (disposed) break
        acknowledged = next.key
        failures = 0
        options.success(result)
      } catch (error) {
        if (disposed) break
        acknowledged = ''
        options.failure(error)
        // Measure current state on retry; never replay stale navigation or bounds.
        if (!pending && failures++ < 2) timer = clock.delay(() => { timer = 0; measure() }, failures * 150)
      }
    }
    busy = false
  }
  const measure = () => {
    if (disposed) return
    clock.cancelFrame(frame)
    frame = clock.frame(() => {
      frame = 0
      if (disposed) return
      const next = options.read()
      pending = { request: next.request, key: JSON.stringify([revision, next.key]) }
      void drain()
    })
  }
  const place = () => {
    if (disposed) return
    failures = 0
    clock.cancelDelay(timer)
    timer = 0
    measure()
  }
  return {
    place,
    // Native moves need a new placement even when CSS bounds are unchanged.
    recover: () => {
      if (disposed) return
      clock.cancelDelay(settle)
      settle = clock.delay(() => { settle = 0; revision++; place() }, 120)
    },
    dispose: () => {
      disposed = true
      pending = undefined
      clock.cancelFrame(frame)
      clock.cancelDelay(timer)
      clock.cancelDelay(settle)
    },
  }
}
