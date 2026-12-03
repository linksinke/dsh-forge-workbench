/**
 * All close routes share one save barrier. Concurrent requests join the first;
 * a rejected/failed save never commits a close action. A timeout must not turn
 * a pending save into a destructive exit.
 */
export function createCloseCoordinator(flush: () => Promise<boolean>) {
  let pending: Promise<boolean> | null = null
  return {
    run(perform: () => Promise<void>, prepare?: () => void): Promise<boolean> {
      if (pending) return pending
      const job = Promise.resolve().then(async () => {
        prepare?.()
        if (!await flush()) return false
        await perform()
        return true
      }).finally(() => { pending = null })
      pending = job
      return job
    },
  }
}
