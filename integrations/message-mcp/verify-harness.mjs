import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url))
const release = resolve(process.env.DSH_FORGE_RELEASE_ROOT || join(sourceRoot, '../dsh-forge-workbench-build/release'))
const engineRequire = createRequire(join(release, 'bundled-runtime/engine/package.json'))
const { Context } = await import(pathToFileURL(engineRequire.resolve('@deepseek-ai/cordis')))
const { McpClientHost } = await import(pathToFileURL(engineRequire.resolve('@deepseek-ai/dsh-mcp-client')))
const ctx = new Context()
const host = new McpClientHost(ctx)
process.chdir(join(release, '程序工作区'))
const report = { date: '2026-12-03', scope: 'official Harness 0.2.3-alpha.3 public McpClientHost probe; actual portable relative config; no engine/app boot or model requests', probes: [] }
for (const channel of ['wechat', 'qq']) {
  const config = host.validate({ serverName: `forge-${channel}`, transport: 'stdio', command: '../bundled-runtime/node/node.exe', args: ['--experimental-strip-types', '../extensions/forge-message-mcp/integrations/message-mcp/server.mjs', '--channel', channel, '--policy', '../data/message-mcp/policies.json'], cwd: '.', toolCallTimeoutMs: 12000, startupTimeoutMs: 15000, closeTimeoutMs: 3000, toolLoading: 'eager' }, ['servers', `forge-${channel}`])
  const result = await host.probe(config, { timeoutMs: 15000 })
  assert.equal(result.ok, true, `Official probe failed for ${channel}`)
  assert.deepEqual(result.toolNames, ['message_status', 'message_poll', 'message_events'])
  assert.equal(result.closeConfirmed, true)
  report.probes.push({ channel, ...result })
}
const evidence = join(sourceRoot, '../dsh-forge-workbench-design/分析/证据/微信QQ-MCP官方宿主验证-20261203.json')
await writeFile(evidence, JSON.stringify(report, null, 2) + '\n')
process.stdout.write(JSON.stringify(report) + '\n')
