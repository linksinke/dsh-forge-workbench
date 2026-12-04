import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

function fixture() {
  const windowEvents = new EventTarget(), documentEvents = new EventTarget()
  let nativeEvent: (() => void) | undefined
  let subscribed: ((off: () => void) => void) | undefined
  let placed = 0, recovered = 0, removed = 0, disconnected = 0
  const source = readFileSync(new URL('../src/lib/native-host-events.ts', import.meta.url), 'utf8').replace(/^import .*\r?\n/gm, '').replace('export function', 'function')
  const context = vm.createContext({ window: windowEvents, document: documentEvents, nativeOverlayLayoutEvent: 'overlay',
    listen: (_name: string, callback: () => void) => { nativeEvent = callback; return new Promise<() => void>(resolve => { subscribed = resolve }) },
    ResizeObserver: class { observe() {} disconnect() { disconnected++ } },
  })
  vm.runInContext(ts.transpile(source), context)
  const stop = context.observeNativeHost({}, () => { placed++ }, () => { recovered++ })
  return { stop, get placed() { return placed }, get recovered() { return recovered }, get removed() { return removed }, get disconnected() { return disconnected },
    window: (name: string) => windowEvents.dispatchEvent(new Event(name)), document: (name: string) => documentEvents.dispatchEvent(new Event(name)),
    native: () => nativeEvent!(), subscribed: async () => { subscribed!(() => { removed++ }); await Promise.resolve() },
  }
}

test('原生移动、焦点、可见性和DOM布局信号均驱动恢复且卸载完整清理', async () => {
  const f = fixture()
  assert.equal(f.placed, 1)
  await f.subscribed()
  f.native(); f.window('focus'); f.window('pageshow'); f.document('visibilitychange')
  assert.equal(f.recovered, 5)
  assert.equal(f.placed, 2)
  f.window('resize'); f.window('scroll'); f.window('overlay')
  assert.equal(f.placed, 5)
  f.stop()
  f.window('resize'); f.window('focus'); f.document('visibilitychange')
  assert.equal(f.placed, 5)
  assert.equal(f.recovered, 5)
  assert.equal(f.removed, 1)
  assert.equal(f.disconnected, 1)
})

test('原生事件订阅晚于卸载完成时立即释放且不恢复旧宿主', async () => {
  const f = fixture()
  f.stop(); await f.subscribed()
  assert.equal(f.removed, 1)
  assert.equal(f.recovered, 0)
})
