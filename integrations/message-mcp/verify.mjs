import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url))
const { values } = parseArgs({ strict: true, options: { release: { type: 'string' }, evidence: { type: 'string' } } })
const release = resolve(values.release || join(sourceRoot, '../dsh-forge-workbench-build/release'))
const evidence = resolve(values.evidence || join(sourceRoot, '../dsh-forge-workbench-design/分析/证据/微信QQ-MCP接入-20261203.json'))
const report = { date: '2026-12-03', scope: 'real stdio MCP; status-only native access; no chat bodies/model requests/client writes', channels: [], defaultPolicyPaused: true, officialEngineStarted: false, exeUpdated: false }
const policyPath = join(release, 'data/message-mcp/policies.json')
const policy = JSON.parse(await readFile(policyPath, 'utf8'))
for (const channel of ['wechat', 'qq']) {
  const client = new Client({ name: 'forge-message-mcp-verifier', version: '0.1.0' })
  const transport = new StdioClientTransport({ command: join(release, 'bundled-runtime/node/node.exe'), args: ['--experimental-strip-types', join(release, 'extensions/forge-message-mcp/integrations/message-mcp/server.mjs'), '--channel', channel, '--policy', policyPath], cwd: join(release, '程序工作区'), stderr: 'pipe' })
  let stderrBytes = 0
  transport.stderr?.on('data', bytes => { stderrBytes += bytes.length })
  try {
    await client.connect(transport, { timeout: 15000 })
    const tools = (await client.listTools()).tools
    assert.deepEqual(tools.map(t => t.name), ['message_status', 'message_poll', 'message_events'])
    assert.ok(tools.every(t => t.annotations?.readOnlyHint))
    const statusResult = await client.callTool({ name: 'message_status', arguments: {} }, undefined, { timeout: 15000 })
    assert.notEqual(statusResult.isError, true)
    const status = JSON.parse(statusResult.content[0].text)
    assert.equal(status.channel, channel); assert.equal(status.sendsSupported, false)
    const blocked = await client.callTool({ name: 'send_message', arguments: { text: 'synthetic-do-not-send' } })
    assert.equal(blocked.isError, true)
    const noWiden = await client.callTool({ name: 'message_poll', arguments: { name: 'synthetic-not-authorized' } })
    assert.equal(noWiden.isError, true)
    let pausedReadVerified = false
    if (!policy.channels[channel].enabled) {
      const pollResult = await client.callTool({ name: 'message_poll', arguments: {} })
      const value = JSON.parse(pollResult.content[0].text)
      assert.equal(value.state, 'paused'); assert.deepEqual(value.events, []); pausedReadVerified = true
    } else report.defaultPolicyPaused = false
    report.channels.push({ channel, mcpHandshake: 'passed', tools: tools.map(t => t.name), status, unknownSendRejected: true, argumentWideningRejected: true, pausedReadVerified, stderrBytes })
  } finally { await client.close(); await transport.close() }
}
await mkdir(resolve(evidence, '..'), { recursive: true })
await writeFile(evidence, JSON.stringify(report, null, 2) + '\n')
process.stdout.write(JSON.stringify(report) + '\n')
