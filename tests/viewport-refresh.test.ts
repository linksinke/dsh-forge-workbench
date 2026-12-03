import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { bilibiliRefreshEvent, engineRefreshEvent, isRefreshKey, refreshSnapshot, refreshViewport, viewDataRefreshEvent } from '../src/lib/viewport-refresh.ts'

test('主视图先保存读取数据，再更新当前面板，不重载应用', async () => {
  const calls: string[] = []
  const original = { draft: '尚未保存的编辑' }
  let current = original
  await refreshViewport('main', {
    readWorkspace: () => refreshSnapshot({
      flush: async () => { calls.push('保存编辑'); return true }, current: () => current,
      load: async () => { calls.push('读最新快照'); return { draft: original.draft, external: true } },
      apply: value => { current = value; calls.push('应用快照') },
    }),
    readEngine: async () => { calls.push('读引擎状态') }, publish: event => calls.push(event),
  })
  assert.deepEqual(calls, ['保存编辑', '读最新快照', '应用快照', '读引擎状态', viewDataRefreshEvent])
  assert.equal(current.draft, original.draft)
})

test('保存失败时停止读取和通知，保留当前草稿', async () => {
  let read = false, applied = false, published = false
  await assert.rejects(refreshViewport('main', {
    readWorkspace: () => refreshSnapshot({ flush: async () => false, current: () => '草稿', load: async () => { read = true; return '' }, apply: () => { applied = true } }),
    readEngine: async () => {}, publish: () => { published = true },
  }), /尚未保存/)
  assert.equal(read || applied || published, false)
})

test('快照读取过程中出现新编辑时，不用旧快照覆盖', async () => {
  let current = { body: '旧内容' }, applied = false
  await assert.rejects(refreshSnapshot({
    flush: async () => true, current: () => current,
    load: async () => { current = { body: '读取期间的新输入' }; return { body: '磁盘旧快照' } },
    apply: value => { applied = true; current = value },
  }), /新的编辑/)
  assert.equal(applied, false)
  assert.equal(current.body, '读取期间的新输入')
})

test('子视图刷新仅发到对应区域，不读取或替换工作台快照', async () => {
  const events: string[] = []
  const services = { readWorkspace: async () => { assert.fail('不能刷新主工作台') }, readEngine: async () => { assert.fail('不能读取无关视图') }, publish: (event: string) => events.push(event) }
  await refreshViewport('engine', services)
  await refreshViewport('bilibili', services)
  await refreshViewport('ai-site', services)
  assert.deepEqual(events, [engineRefreshEvent, bilibiliRefreshEvent, 'forge:refresh-ai-site'])
})

test('刷新快捷键覆盖Ctrl R、Cmd R和F5，普通输入不触发', () => {
  const base = { key: 'r', ctrlKey: false, metaKey: false, altKey: false }
  assert.equal(isRefreshKey(base), false)
  assert.equal(isRefreshKey({ ...base, ctrlKey: true }), true)
  assert.equal(isRefreshKey({ ...base, key: 'R', metaKey: true }), true)
  assert.equal(isRefreshKey({ ...base, key: 'F5' }), true)
  assert.equal(isRefreshKey({ ...base, ctrlKey: true, altKey: true }), false)
})

const bridge = readFileSync(new URL('../src-tauri/src/viewport_bridge.js', import.meta.url), 'utf8')
function fixture(origin: string) {
  const url = new URL(origin)
  const listeners: Record<string, (event: any) => void> = {}
  const location = { origin, protocol: url.protocol, hostname: url.hostname, href: '' }
  vm.runInNewContext(bridge, { location, addEventListener: (name: string, handler: (event: any) => void) => { listeners[name] = handler } })
  return { listeners, location }
}

test('官方对话、B站和AI官网拦截默认菜单，只传递动作和视口坐标', () => {
  for (const origin of ['http://127.0.0.1:30001', 'https://www.bilibili.com', 'https://b23.tv', 'https://chat.deepseek.com', 'https://www.qianwen.com', 'https://passport.qianwen.com', 'https://www.doubao.com', 'https://www.kimi.com', 'https://chatglm.cn']) {
    const f = fixture(origin)
    let prevented = false, stopped = false
    f.listeners.contextmenu({ clientX: 18, clientY: 29, preventDefault: () => { prevented = true }, stopImmediatePropagation: () => { stopped = true } })
    assert.equal(prevented && stopped, true)
    assert.equal(f.location.href, `${origin}/_forge/viewport?action=menu&x=18&y=29`)
    f.listeners.keydown({ key: 'F5', altKey: false, preventDefault: () => {}, stopImmediatePropagation: () => {} })
    assert.equal(f.location.href, `${origin}/_forge/viewport?action=refresh&x=0&y=0`)
  }
})

test('无关网站和伪装B站域名不安装桥接，普通键盘输入不导航', () => {
  for (const origin of ['https://example.com', 'https://www.bilibili.com.example.com', 'http://www.bilibili.com', 'https://chat.deepseek.com.example.com', 'https://notqianwen.com', 'http://www.kimi.com']) {
    assert.deepEqual(Object.keys(fixture(origin).listeners), [])
  }
  const f = fixture('https://www.bilibili.com')
  f.listeners.keydown({ key: 'r', altKey: false, ctrlKey: false, metaKey: false })
  assert.equal(f.location.href, '')
})
