import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
const adapter = readFileSync(new URL('../src-tauri/src/engine_ui_speech.js', import.meta.url), 'utf8')


/**
 * 构造引擎聊天宿主的模拟环境，并在隔离上下文中加载语音适配脚本。
 *
 * @param origin 宿主页面来源，决定语音入口是否注入，默认本机引擎地址
 * @param compact 是否初始启用紧凑布局，默认 false
 * @returns 测试句柄集合，包含模拟的 window/document/location、语音帧注入
 *          （frame）、按压与松开手势（press/release）、会话与工具栏切换，
 *          以及草稿文本（text）、发送次数（clicks）、按钮挂载位置（tools）等断言入口
 */
function fixture(origin = 'http://127.0.0.1:30001', compact = false) {
  let current = 'session-a', tick = () => {}, text = '已有草稿', input: any
  const listeners: Record<string, () => void> = {}
  let clicks = 0, primaryKind = 'send', disabled = false, busy = false, uuid = 0
  const primary = { get disabled() { return disabled }, getAttribute: () => String(busy), querySelector: () => ({ getAttribute: () => primaryKind === 'send' ? 'M8.3125 0.980183 rest' : 'M8 2a6' }), click() { clicks++ } }
  const nodes: any[] = []
  const attributes = new Set<string>()
  const toolsAttributes = new Set<string>()
  let toolbarAvailable = true
  const card: any = { parentElement: null, querySelector: (s: string) => s === 'button[aria-busy]' ? primary : toolbarAvailable ? { parentElement: toolbar } : null }
  const row: any = { parentElement: card }
  const toolbar: any = { parentElement: row, append(node: any) { node.parentElement = this } }
  const parent = {}
  const element = () => ({ className: '', textContent: '', dataset: {}, title: '', parentElement: null as any, focus() {}, setPointerCapture() {}, setAttribute() {}, toggleAttribute(name: string, enabled: boolean) { enabled ? toolsAttributes.add(name) : toolsAttributes.delete(name) }, addEventListener(name: string, cb: () => void) { (this as any)[name] = cb }, append(...children: any[]) { children.forEach(child => { child.parentElement = this }); nodes.push(...children) }, remove() { this.parentElement = null } })
  input = { parentElement: parent, get textContent() { return text }, isConnected: true, focus() {}, closest: () => card, after(node: any) { node.parentElement = parent } }
  const document = { readyState: 'complete', hidden: false, head: { appendChild() {} }, createElement: element,
    documentElement: { toggleAttribute(name: string, enabled: boolean) { enabled ? attributes.add(name) : attributes.delete(name) } },
    addEventListener: (name: string, cb: () => void) => { listeners[name] = cb }, querySelector: () => input, querySelectorAll: () => [], createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    execCommand: (command: string, _flag: boolean, value: string) => { assert.equal(command, 'insertText'); text += value; return true } }
  const window: any = { __forgeEngineLayoutCompact: compact, getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
  const location = { origin, href: '' }
  const timers: (() => void)[] = []
  vm.runInNewContext(adapter, { window, document, location, crypto: { randomUUID: () => ++uuid === 1 ? 'run-a' : `run-${uuid}` }, localStorage: { getItem: () => JSON.stringify({ sessionId: current }) }, addEventListener: (name: string, cb: () => void) => { listeners[name] = cb }, setInterval: (fn: () => void) => { tick = fn }, requestAnimationFrame: (fn: () => void) => timers.push(fn), InputEvent: class {} })
  let sequence = 0
  const event = (name: string, values = {}) => nodes[0][name]({ button: 0, pointerId: 1, isPrimary: true, preventDefault() {}, ...values })
  return { window, document, location, nodes, attributes, toolsAttributes, toolbar, parent, event, press: () => event('pointerdown'), release: () => event('pointerup'), get clicks() { return clicks }, configure: (kind: string, blocked = false, sending = false) => { primaryKind = kind; disabled = blocked; busy = sending }, edit: (value: string) => { text = value }, emit: (name: string) => listeners[name](), get tools() { return nodes[0].parentElement }, get text() { return text }, setToolbar: (available: boolean) => { toolbarAvailable = available }, flushTimers: () => { for (let i = 0; i < 6 && timers.length; i++) timers.splice(0).forEach(fn => fn()) }, setSession: (id: string) => { current = id }, tick: () => tick(), frame: (kind: string, value = '', runId = 'run-a', seq?: number) => window.__forgeSpeech({ kind, text: value, runId, sequence: seq ?? ++sequence }) }
}

test('按下立即反馈且无文字提示，松开等待末句后仅发送一次', () => {
  const f = fixture()
  f.press(); assert.equal(f.nodes[0].dataset.active, 'true')
  f.frame('begin'); f.frame('ready'); f.frame('partial', '正在说话')
  assert.equal(f.nodes.length, 1); assert.equal(f.nodes[0].title, '')
  assert.equal(f.text, '已有草稿')
  f.frame('final', '第一句', 'run-a', 4)
  f.frame('final', '第一句', 'run-a', 4)
  f.frame('final', '旧流', 'run-old', 8)
  assert.equal(f.text, '已有草稿第一句')
  assert.equal(f.clicks, 0); f.release()
  f.frame('final', '末句', 'run-a', 5)
  f.frame('done', '', 'run-a', 6); f.frame('done', '', 'run-a', 7); f.flushTimers()
  assert.equal(f.text, '已有草稿第一句末句'); assert.equal(f.clicks, 1)
  assert.equal(f.nodes[0].dataset.active, 'false')
})

test('切换会话/隐藏停止采集，后到句子不会串入其他会话', () => {
  const f = fixture(); f.press(); f.frame('begin'); f.setSession('session-b'); f.tick(); f.frame('final', '不应写入')
  assert.equal(f.text, '已有草稿'); assert.ok(f.location.href.includes('action=cancel'))
  const hidden = fixture(); hidden.press(); hidden.frame('begin'); hidden.document.hidden = true; hidden.emit('visibilitychange'); hidden.frame('final', '不应写入')
  assert.equal(hidden.text, '已有草稿')
})

test('入口紧邻编辑器，固定动作桥不传语音正文，外部站点无入口', () => {
  const f = fixture(); f.press(); assert.ok(f.location.href.endsWith('/_forge/speech?action=start&runId=run-a'))
  f.release(); assert.ok(f.location.href.includes('action=stop&runId=run-a'))
  assert.equal(fixture('https://example.com').window.__forgeSpeech, undefined)
  assert.equal(adapter.includes('正在启动语音'), false)
})

test('宿主隐藏重置按钮，重新展开不接受旧听写的句子', () => {
  const f = fixture(); f.press(); f.frame('begin'); f.frame('partial', '临时文字'); f.window.__forgeSpeechReset(); f.frame('final', '旧句子')
  f.frame('begin'); assert.equal(f.text, '已有草稿'); assert.equal(f.nodes[0].dataset.active, 'false')
})

test('仅指定宿主启用紧凑布局，语音进入权限工具组，切回完整页恢复位置且草稿不变', () => {
  const f = fixture()
  assert.equal(f.tools.parentElement, f.parent)
  assert.equal(f.attributes.size, 0)
  f.window.__forgeEngineLayout(true)
  assert.ok(f.attributes.has('data-forge-engine-compact'))
  assert.equal(f.tools.parentElement, f.toolbar)
  assert.ok(f.toolsAttributes.has('data-toolbar'))
  f.window.__forgeEngineLayout(false)
  assert.equal(f.attributes.size, 0)
  assert.equal(f.tools.parentElement, f.parent)
  assert.equal(f.toolsAttributes.size, 0)
  assert.equal(f.text, '已有草稿')
})

test('工具栏尚未加载时语音回退编辑器旁，加载后自动归位且不重复创建按钮', () => {
  const f = fixture(undefined, true)
  f.setToolbar(false); f.tick()
  assert.equal(f.tools.parentElement, f.parent)
  f.setToolbar(true); f.tick(); f.tick()
  assert.equal(f.tools.parentElement, f.toolbar)
  assert.equal(f.nodes.length, 1)
})

test('学习宿主单独隐藏会话标题栏，切换宿主恢复且不改变草稿与紧凑模式', () => {
  const f = fixture()
  f.window.__forgeEngineLayout(false, true)
  assert.ok(f.attributes.has('data-forge-engine-hide-header'))
  assert.equal(f.attributes.has('data-forge-engine-compact'), false)
  assert.equal(f.tools.parentElement, f.parent)
  f.window.__forgeEngineLayout(true)
  assert.equal(f.attributes.has('data-forge-engine-hide-header'), false)
  assert.ok(f.attributes.has('data-forge-engine-compact'))
  assert.equal(f.text, '已有草稿')
})

test('空录音和识别失败不发送原草稿，失败文字也不显示为提示', () => {
  for (const kind of ['done', 'error']) {
    const f = fixture(undefined, true); f.press(); f.release(); f.frame(kind, '不显示的提示'); f.flushTimers()
    assert.equal(f.clicks, 0); assert.equal(f.text, '已有草稿'); assert.equal(f.nodes.length, 1)
  }
})

test('取消手势、窗口失焦及松开后切换会话均不发送，已有识别保留', () => {
  for (const cause of ['pointercancel', 'lostpointercapture', 'blur', 'session']) {
    const f = fixture(); f.press(); f.frame('final', '已识别')
    if (cause === 'blur') f.emit('blur')
    else if (cause === 'session') { f.release(); f.frame('done'); f.setSession('elsewhere') }
    else f.event(cause)
    f.frame('done'); f.flushTimers(); assert.equal(f.clicks, 0); assert.equal(f.text, '已有草稿已识别')
  }
})

test('停止、继续、禁用、发送中按钮和人工改稿不会被误点击，失败后不延迟重发', () => {
  for (const cause of ['stop', 'retry', 'disabled', 'busy', 'edit']) {
    const f = fixture(); f.press(); f.frame('final', '识别'); f.release(); f.frame('done')
    if (cause === 'edit') f.edit('人工修改')
    else f.configure(cause === 'disabled' || cause === 'busy' ? 'send' : cause, cause === 'disabled', cause === 'busy')
    f.flushTimers(); f.configure('send'); f.flushTimers(); assert.equal(f.clicks, 0)
  }
})

test('快速松开保留发送意图，键盘长按不重复启动，抬键才发送', () => {
  const f = fixture(); f.press(); f.release(); f.frame('begin'); f.frame('final', '末句'); f.frame('done'); f.flushTimers()
  assert.equal(f.clicks, 1)
  const k = fixture(); k.event('keydown', { key: ' ', repeat: false }); k.event('keydown', { key: ' ', repeat: true })
  k.frame('final', '键盘'); assert.equal(k.clicks, 0)
  k.event('keyup', { key: ' ' }); k.frame('done'); k.flushTimers(); assert.equal(k.clicks, 1)
})
