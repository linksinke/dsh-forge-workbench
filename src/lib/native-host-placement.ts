interface Clock {
  frame: (callback: () => void) => number
  cancelFrame: (id: number) => void
  delay: (callback: () => void, ms: number) => number
  cancelDelay: (id: number) => void
}

/** Acknowledge successful placements only; newer geometry supersedes pending work. */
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
