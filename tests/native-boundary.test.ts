import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

test('原生业务能力只授予本地主WebView，不随父窗口扩散', () => {
  const capability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/main.json', import.meta.url), 'utf8'))
  assert.deepEqual(capability.webviews, ['main'])
  assert.equal(capability.windows, undefined)
  assert.equal(capability.remote, undefined)
  assert.equal(capability.local, true)
  for (const permission of ['workbench', 'core:default', 'core:app:allow-exit', 'core:window:allow-hide', 'core:window:allow-set-theme']) {
    assert.ok(capability.permissions.includes(permission), `${permission} 必须保留给主WebView`)
  }
})
