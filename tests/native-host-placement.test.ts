import assert from 'node:assert/strict'
import test from 'node:test'
import { createNativeHostPlacement } from '../src/lib/native-host-placement.ts'

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
function fixture(send?: (request: { visible: boolean; x: number }) => Promise<void>) {
  let id = 0, now = 0
  const frames = new Map<number, () => void>()
  const timers = new Map<number, { at: number; run: () => void }>()
  let current = { visible: true, x: 10 }
  const requests: typeof current[] = []
  let successes = 0, failures = 0
  const placement = createNativeHostPlacement({
    read: () => ({ request: { ...current }, key: JSON.stringify(current) }),
    send: async request => { requests.push(request); await send?.(request) },
    success: () => { successes++ }, failure: () => { failures++ },
  }, {
    frame: callback => { frames.set(++id, callback); return id }, cancelFrame: value => { frames.delete(value) },
    delay: (run, ms) => { timers.set(++id, { at: now + ms, run }); return id }, cancelDelay: value => { timers.delete(value) },
  })
  return { placement, requests, set: (next: Partial<typeof current>) => { current = { ...current, ...next } },
    get successes() { return successes }, get failures() { return failures }, get timers() { return timers.size },
    frame: async () => { const next = [...frames.values()]; frames.clear(); next.forEach(run => run()); await flush() },
    advance: (ms: number) => { now += ms; for (const [key, timer] of [...timers]) if (timer.at <= now) { timers.delete(key); timer.run() } },
  }
}

test('移动结束即使尺寸位置未变也重新显示，事件风暴只合并一次', async () => {
  const f = fixture()
  f.placement.place(); await f.frame()
  f.placement.place(); await f.frame()
  assert.equal(f.requests.length, 1)
  for (let i = 0; i < 50; i++) { f.placement.recover(); f.advance(2) }
  assert.equal(f.timers, 1)
  f.advance(120); await f.frame()
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.requests[0], f.requests[1])
})

test('临时同步失败不被去重吞掉，自动读取最新尺寸重试', async () => {
  let attempt = 0
  const f = fixture(async () => { if (++attempt === 1) throw new Error('transient') })
  f.placement.place(); await f.frame()
  f.set({ x: 80 }); f.advance(150); await f.frame()
  assert.equal(f.failures, 1)
  assert.equal(f.successes, 1)
  assert.equal(f.requests[1].x, 80)
})

test('连续失败最多自动重试两次，后续窗口事件仍可恢复', async () => {
  let fail = true
  const f = fixture(async () => { if (fail) throw new Error('transient') })
  f.placement.place(); await f.frame()
  for (let i = 0; i < 5; i++) { f.advance(1000); await f.frame() }
  assert.equal(f.requests.length, 3)
  assert.equal(f.timers, 0)
  fail = false; f.placement.recover(); f.advance(120); await f.frame()
  assert.equal(f.successes, 1)
})

test('旧显示请求未结束时关闭遮挡再恢复，最终采用最新状态', async () => {
  let release: (() => void) | undefined
  let count = 0
  const f = fixture(async () => { if (++count === 1) await new Promise<void>(resolve => { release = resolve }) })
  f.placement.place(); await f.frame()
  f.set({ visible: false }); f.placement.place(); await f.frame()
  f.set({ visible: true, x: 120 }); f.placement.place(); await f.frame()
  release!(); await flush()
  assert.deepEqual(f.requests, [{ visible: true, x: 10 }, { visible: true, x: 120 }])
})

test('最小化隐藏和恢复均能传达，恢复无需改变区域尺寸', async () => {
  const f = fixture()
  f.placement.place(); await f.frame()
  f.set({ visible: false }); f.placement.place(); await f.frame()
  f.set({ visible: true }); f.placement.recover(); f.advance(120); await f.frame()
  assert.deepEqual(f.requests.map(value => value.visible), [true, false, true])
})

test('请求进行时回到原位置仍发送最终位置，不被旧确认值跳过', async () => {
  let release: (() => void) | undefined
  let count = 0
  const f = fixture(async () => { if (++count === 2) await new Promise<void>(resolve => { release = resolve }) })
  f.placement.place(); await f.frame()
  f.set({ x: 20 }); f.placement.place(); await f.frame()
  f.set({ x: 10 }); f.placement.place(); await f.frame()
  release!(); await flush()
  assert.deepEqual(f.requests.map(value => value.x), [10, 20, 10])
})

test('卸载取消延迟恢复和重试，晚到结果不更新旧宿主', async () => {
  let release: (() => void) | undefined
  const f = fixture(async () => { await new Promise<void>(resolve => { release = resolve }) })
  f.placement.place(); await f.frame()
  f.placement.recover(); f.placement.dispose()
  release!(); await flush()
  f.advance(1000); await f.frame()
  assert.equal(f.requests.length, 1)
  assert.equal(f.successes, 0)
  assert.equal(f.timers, 0)
})
