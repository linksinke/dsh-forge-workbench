import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { avoidInlineOverlays, inlineBounds } from '../src/features/chat/engine-ui-layout.ts'

const bridge = readFileSync(new URL('../src-tauri/src/engine_ui_bridge.js', import.meta.url), 'utf8')
const select = readFileSync(new URL('../src-tauri/src/engine_ui_select.js', import.meta.url), 'utf8')
const insertText = readFileSync(new URL('../src-tauri/src/engine_ui_insert_text.js', import.meta.url), 'utf8')
function fixture(origin = 'http://127.0.0.1:30001') {
  const local = new Map<string, string>()
  const session = new Map<string, string>()
  let reloads = 0
  let tick = () => {}
  const listeners: Record<string, (...args: any[]) => void> = {}
  const storage = (map: Map<string, string>) => ({ getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value) } })
  const environment = { location: { origin, href: '', reload: () => { reloads++ } }, document: { hidden: false }, localStorage: storage(local), sessionStorage: storage(session), setInterval: (fn: () => void) => { tick = fn }, addEventListener: (name: string, callback: (...args: any[]) => void) => { listeners[name] = callback } }
  const context = vm.createContext(environment)
  return { local, session, environment, context, listeners, get reloads() { return reloads }, tick: () => tick(), seed: (id: string | null) => vm.runInContext(bridge.replace('__FORGE_INITIAL_SELECTION__', () => JSON.stringify(id)).replace('__FORGE_BOOT_MARKER__', () => '"boot"'), context), select: (id: string) => vm.runInContext(select.replace('__FORGE_TARGET_SELECTION__', () => JSON.stringify(id)), context) }
}

test('官方页面初次选择指定会话，后续刷新不覆盖官方新选择', () => {
  const f = fixture()
  f.seed('session-a')
  assert.equal(JSON.parse(f.local.get('dsh.sessions.current')!).sessionId, 'session-a')
  f.local.set('dsh.sessions.current', JSON.stringify({ sessionId: 'session-b' }))
  f.seed('session-a')
  assert.equal(JSON.parse(f.local.get('dsh.sessions.current')!).sessionId, 'session-b')
})

test('没有指定会话时承接官方恢复值，桥只发送选择ID', () => {
  const f = fixture()
  f.local.set('dsh.sessions.current', JSON.stringify({ sessionId: 'a/b?c', draft: '私人内容', token: 'secret' }))
  f.seed(null)
  f.tick()
  assert.equal(f.environment.location.href, 'http://127.0.0.1:30001/_forge/selection?id=a%2Fb%3Fc')
  assert.ok(!f.environment.location.href.includes('secret'))
  f.environment.location.href = ''
  f.tick()
  assert.equal(f.environment.location.href, '')
})

test('后台、损坏存储和非本机页面不发会话通知', () => {
  const f = fixture()
  f.seed(null)
  f.local.set('dsh.sessions.current', '{invalid')
  f.tick()
  f.local.set('dsh.sessions.current', JSON.stringify({ sessionId: 'valid' }))
  f.environment.document.hidden = true
  f.tick()
  assert.equal(f.environment.location.href, '')
  const remote = fixture('https://example.com')
  remote.seed('private')
  assert.equal(remote.local.size, 0)
})

test('外部明确切换才刷新，同一会话及几何调整无需刷新', () => {
  const f = fixture()
  f.seed('a')
  f.select('a')
  assert.equal(f.reloads, 0)
  f.select('b')
  assert.equal(f.reloads, 1)
  f.select('b')
  assert.equal(f.reloads, 1)
  assert.deepEqual(JSON.parse(f.local.get('dsh.sessions.current')!), { sessionId: 'b' })
})

test('从子智能体返回根会话时清除旧子智能体地址', () => {
  const f = fixture()
  f.local.set('dsh.sessions.current', JSON.stringify({ sessionId: 'root', subagentAddress: { child: 'child' } }))
  f.select('root')
  assert.equal(f.reloads, 1)
  assert.deepEqual(JSON.parse(f.local.get('dsh.sessions.current')!), { sessionId: 'root' })
})

test('官方页面中的Ctrl K交还工作台搜索，不调用window.open', () => {
  const f = fixture()
  f.seed(null)
  let prevented = false
  f.listeners.keydown({ ctrlKey: true, key: 'k', preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(f.environment.location.href, 'http://127.0.0.1:30001/_forge/search')
})

test('子页面边界按逻辑像素裁切，不重复乘DPI，隐藏尺寸不挂载', () => {
  assert.deepEqual(inlineBounds({ x: 20, y: 30, width: 500, height: 600 }, { width: 800, height: 700 }), { x: 20, y: 30, width: 500, height: 600 })
  assert.deepEqual(inlineBounds({ x: -20, y: 30, width: 500, height: 900 }, { width: 400, height: 700 }), { x: 0, y: 30, width: 400, height: 670 })
  assert.equal(inlineBounds({ x: 20, y: 30, width: 0, height: 0 }, { width: 800, height: 700 }), undefined)
  assert.equal(inlineBounds({ x: NaN, y: 30, width: 50, height: 60 }, { width: 800, height: 700 }), undefined)
})

test('子网页不能越过主工作区边界', () => {
  const page = { x: 8, y: 170, width: 780, height: 680 }
  const viewport = { width: 1280, height: 940 }
  const full = { x: 0, y: 110, width: 1280, height: 798 }
  const docked = { ...full, height: 458 }
  assert.deepEqual(inlineBounds(page, viewport, docked), { x: 8, y: 170, width: 780, height: 398 })
  assert.deepEqual(inlineBounds(page, viewport, full), page)
  assert.equal(inlineBounds({ x: 800, y: 600, width: 400, height: 250 }, viewport, docked), undefined)
  assert.equal(inlineBounds(page, viewport, { ...docked, height: NaN }), undefined)
})

test('底栏弹窗不重叠时保持网页原尺寸，重叠时临时隐藏而不裁切变形', () => {
  const site = { x: 8, y: 170, width: 780, height: 510 }
  const rightPanel = { x: 848, y: 200, width: 420, height: 480 }
  assert.deepEqual(avoidInlineOverlays(site, [rightPanel]), site)
  const centeredPanel = { x: 430, y: 350, width: 420, height: 330 }
  assert.equal(avoidInlineOverlays(site, [centeredPanel]), undefined)
  assert.deepEqual(avoidInlineOverlays(site, []), site)
})

test('完全或局部重叠均隐藏该宿主，无效浮层不影响原尺寸', () => {
  const chat = { x: 810, y: 170, width: 460, height: 510 }
  assert.equal(avoidInlineOverlays(chat, [{ x: 800, y: 140, width: 480, height: 560 }]), undefined)
  assert.equal(avoidInlineOverlays({ x: 0, y: 0, width: 1000, height: 600 }, [{ x: 600, y: 0, width: 400, height: 600 }, { x: 0, y: 400, width: 600, height: 200 }]), undefined)
  assert.deepEqual(avoidInlineOverlays(chat, [{ x: NaN, y: 0, width: 10, height: 10 }]), chat)
})

test('语音文本只写入官方 composer，不触发发送动作', () => {
  let inserted = ''
  let focused = false
  const input = { focus: () => { focused = true }, contains: () => true, dispatchEvent: () => true }
  const selection = { anchorNode: input, rangeCount: 0 }
  const environment = {
    window: null as any,
    document: {
      querySelector: (selector: string) => selector === '[data-composer-input][contenteditable="true"]' ? input : null,
      execCommand: (command: string, _ui: boolean, text: string) => { assert.equal(command, 'insertText'); inserted = text; return true },
    },
    Date,
  }
  environment.window = { getSelection: () => selection }
  vm.runInNewContext(insertText.replace('__FORGE_INSERT_TEXT__', () => JSON.stringify('整理今天的计划')), environment)
  assert.equal(focused, true)
  assert.equal(inserted, '整理今天的计划')
  assert.equal(insertText.includes('submit'), false)
})
