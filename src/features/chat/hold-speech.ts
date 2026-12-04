export interface SpeechAction { action: 'start' | 'stop' | 'cancel'; runId: string }
export interface SpeechFrame { kind: string; text: string }
interface Ports {
  deliver(frame: SpeechFrame & { runId: string; sequence: number }): Promise<unknown>
  recognize(runId: string, onFrame: (frame: SpeechFrame) => void): Promise<unknown>
  stop(runId: string, discard: boolean): Promise<unknown>
}

/** Serial native ownership; release/cancel intent survives recognizer startup. */
export function createHoldSpeech(ports: Ports) {
  let current: { id: string; released: boolean; cancelled: boolean } | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let disposed = false
  const stop = (run: NonNullable<typeof current>) => ports.stop(run.id, run.cancelled).catch(() => undefined)
  const action = (event: SpeechAction) => {
    if (disposed) return
    if (event.action !== 'start') {
      if (current?.id !== event.runId) return
      current.released = true
      current.cancelled ||= event.action === 'cancel'
      void stop(current)
      return
    }
    if (current && !current.cancelled) return
    const run = { id: event.runId, released: false, cancelled: false }
    current = run
    queue = queue.catch(() => undefined).then(async () => {
      if (disposed || run.cancelled) return
      let sequence = 0
      let delivery = Promise.resolve()
      const send = (frame: SpeechFrame) => {
        const message = { ...frame, runId: run.id, sequence: ++sequence }
        delivery = delivery.then(async () => {
          if (!disposed && !run.cancelled) await ports.deliver(message)
        })
        return delivery
      }
      try {
        await send({ kind: 'begin', text: '' })
        if (disposed || run.cancelled) return
        // A complete tap during begin delivery never starts the microphone later.
        if (!run.released) await ports.recognize(run.id, frame => {
          if (frame.kind === 'ready' && run.released) void stop(run)
          if (disposed || run.cancelled) return
          void send(frame).catch(() => { run.cancelled = true; void stop(run) })
        })
        await send({ kind: 'done', text: '' })
      } catch {
        delivery = delivery.catch(() => undefined)
        await send({ kind: 'error', text: '' }).catch(() => undefined)
      } finally {
        if (current === run) current = undefined
      }
    })
  }
  return {
    action,
    idle: () => queue,
    cancel() { if (current) { current.cancelled = true; current.released = true; void stop(current) } },
    dispose() { this.cancel(); disposed = true },
  }
}
