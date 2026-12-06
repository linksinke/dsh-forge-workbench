import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '../integrations/message-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js'
import { StdioClientTransport } from '../integrations/message-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js'
import { buildMcpRuntime } from './build-mcp-runtime.mjs'

const source = resolve(fileURLToPath(new URL('..', import.meta.url)))

async function treeBytes(path) {
  const { readdir, stat } = await import('node:fs/promises')
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    total += entry.isDirectory() ? await treeBytes(child) : (await stat(child)).size
  }
  return total
}

async function smoke({ name, server, args, expected }) {
  const started = performance.now()
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', server, ...args],
    cwd: source,
    stderr: 'pipe',
  })
  const client = new Client({ name: `forge-runtime-${name}-verifier`, version: '1.0.0' }, { capabilities: {} })
  try {
    await client.connect(transport)
    const listed = await client.listTools()
    const tools = listed.tools.map(tool => tool.name).sort()
    for (const tool of expected) assert.ok(tools.includes(tool), `${name} missing ${tool}`)
    return { name, tools, coldStartMs: Math.round(performance.now() - started) }
  } finally {
    await client.close()
  }
}

export async function verifyMcpRuntime() {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-mcp-runtime-中文 空格-'))
  const fixture = join(temporary, '隔离 候选')
  const runtimeDir = join(fixture, 'app/services/mcp-sdk')
  await mkdir(join(fixture, 'data/config/local-mcp'), { recursive: true })
  await mkdir(join(fixture, 'data/config/message-mcp'), { recursive: true })
  await mkdir(join(fixture, 'work/default'), { recursive: true })
  await writeFile(join(fixture, 'layout.json'), JSON.stringify({ layoutVersion: 2, roots: { app: 'app', data: 'data', work: 'work' } }))
  await writeFile(join(fixture, 'data/config/local-mcp/policy.local.json'), JSON.stringify({ version: 1, blender: { enabled: true, generation: 1 }, desktop: { enabled: true, generation: 1 } }))
  const messagePolicy = { version: 1, channels: { wechat: { enabled: false, rules: [], isolated: [] }, qq: { enabled: false, rules: [], isolated: [] } } }
  await writeFile(join(fixture, 'data/config/message-mcp/policies.json'), JSON.stringify(messagePolicy))
  const built = await buildMcpRuntime({ outDir: runtimeDir })
  assert.equal(await treeBytes(runtimeDir), built.bytes)
  assert.ok(built.bytes <= 5 * 1024 * 1024, `runtime too large: ${built.bytes}`)
  const runtime = join(runtimeDir, 'runtime.mjs')
  const common = ['--sdk', runtime]
  const services = []
  for (const channel of ['wechat', 'qq']) {
    services.push(await smoke({
      name: channel,
      server: join(source, 'integrations/message-mcp/server.mjs'),
      args: ['--channel', channel, '--policy', join(fixture, 'data/config/message-mcp/policies.json'), '--sdk', channel === 'qq' ? join(runtimeDir, 'package.json') : runtime],
      expected: ['message_status', 'message_poll', 'message_events'],
    }))
  }
  services.push(await smoke({ name: 'creative', server: join(source, 'integrations/creative-mcp/server.mjs'), args: ['--root', fixture, ...common], expected: ['creative_status', 'creative_submit'] }))
  services.push(await smoke({ name: 'desktop', server: join(source, 'integrations/desktop-mcp/server.mjs'), args: ['--root', fixture, ...common], expected: ['desktop_windows', 'desktop_capture', 'desktop_focus'] }))
  const oldBytes = await treeBytes(join(source, 'integrations/message-mcp/node_modules'))
  const savedBytes = oldBytes - built.bytes
  assert.ok(savedBytes >= 10 * 1024 * 1024, `insufficient saving: ${savedBytes}`)
  assert.equal(await readFile(join(runtimeDir, 'source-package-lock.json'), 'utf8'), await readFile(join(source, 'integrations/message-mcp/package-lock.json'), 'utf8'))
  return { fixture, oldBytes, newBytes: built.bytes, savedBytes, hasNodeModules: false, built, services }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await verifyMcpRuntime()))
