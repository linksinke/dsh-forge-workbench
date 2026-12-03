/**
 * 创建关闭协调器，让所有关闭入口共用同一道保存屏障。
 *
 * 并发调用会直接加入首个进行中的任务；保存被拒绝或失败时绝不提交关闭动作，
 * 超时也不会把未完成的保存变成破坏性退出。
 *
 * @param flush 保存屏障，返回 true 表示可以继续关闭，返回 false 表示中止本次关闭
 * @returns 协调器对象，其 run 方法负责依次执行 prepare、flush 与 perform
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
