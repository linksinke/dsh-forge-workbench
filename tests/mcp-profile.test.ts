import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolveTestPython } from '../scripts/resolve-test-python.mjs'

test('MCP安装器保全旧服务，重复条目合并、冲突拒绝、失败回退及官方合成回归', () => {
  const python = resolveTestPython()
  const result = spawnSync(python.executable, ['-B', fileURLToPath(new URL('../integrations/test_mcp_profile.py', import.meta.url))], {
    encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...process.env, PYTHONUTF8: '1' },
  })
  assert.equal(result.status, 0, `${result.error?.message || ''}\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /Ran 8 tests/)
})
