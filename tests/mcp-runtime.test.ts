import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyMcpRuntime } from '../scripts/verify-mcp-runtime.mjs'
import { validateMcpSdkSource } from '../scripts/build-mcp-runtime.mjs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('SDK构建源使用工程锁与完整依赖，显式坏路径不回退到发行包', async () => {
  const checked = await validateMcpSdkSource()
  assert.equal(checked.sdkSource, resolve('integrations/message-mcp'))
  assert.equal(checked.sdk.version, '1.32.2')
  const invalid = await mkdtemp(join(tmpdir(), 'forge-sdk-source-'))
  await assert.rejects(validateMcpSdkSource(invalid), /SDK_BUILD_SOURCE_MISSING/)
  const lock = JSON.parse(await readFile(resolve('integrations/message-mcp/package-lock.json'), 'utf8'))
  lock.packages['node_modules/@modelcontextprotocol/sdk'].version = '0.0.0'
  await writeFile(join(invalid, 'package-lock.json'), JSON.stringify(lock))
  await assert.rejects(validateMcpSdkSource(invalid), /SDK_LOCK_MISMATCH/)
  await writeFile(join(invalid, 'package-lock.json'), await readFile(resolve('integrations/message-mcp/package-lock.json')))
  await assert.rejects(validateMcpSdkSource(invalid), /SDK_BUILD_DEPENDENCIES_MISSING/)
})

test('bundled MCP runtime is isolated, compact and serves all four stdio entries', async () => {
  const result = await verifyMcpRuntime()
  assert.equal(result.hasNodeModules, false)
  assert.equal(result.services.length, 4)
  assert.ok(result.savedBytes >= 10 * 1024 * 1024)
})
