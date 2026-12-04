import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheRoot, evidenceRoot, nodeExecutable, releaseRoot } from './build-layout.mjs';

const { layout } = await import('../integrations/portable-layout.mjs');
const runtime = layout(releaseRoot).path('engine');
const root = join(cacheRoot, `extension-catalog-${Date.now()}`);
const node = nodeExecutable;
const require = createRequire(join(runtime, 'package.json'));
const WebSocket = require('ws');
const report = { startedAt: new Date().toISOString(), root, checks: [], modelRequests: 0, privateCredentialsRead: false };
const env = {};
for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
  if (process.env[key]) env[key] = process.env[key];
}
Object.assign(env, {
  DSH_HOME: join(root, 'data', 'engine-home'), DSH_AGENTS_HOME: join(root, 'data', 'agents'),
  USERPROFILE: join(root, 'data', 'profile'), HOME: join(root, 'data', 'profile'),
  APPDATA: join(root, 'data', 'appdata'), LOCALAPPDATA: join(root, 'data', 'localappdata'),
  TEMP: join(root, 'data', 'tmp'), TMP: join(root, 'data', 'tmp'),
  DSH_TELEMETRY_DISABLED: '1', NO_COLOR: '1',
});
for (const path of Object.values(env).filter(value => typeof value === 'string' && value.startsWith(root))) await mkdir(path, { recursive: true });
const workspaces = [join(root, '场景 A'), join(root, '场景 B')];
for (let index = 0; index < workspaces.length; index++) {
  const skills = join(workspaces[index], '.dsh', 'skills');
  await mkdir(skills, { recursive: true });
  await writeFile(join(skills, 'scene-method.md'), `---\nname: scene-method-${index}\ndescription: Scene ${index} method\n---\nRead the local scene evidence.\n`, 'utf8');
  await writeFile(join(skills, 'user-only.md'), '---\nname: user-only\ndescription: Explicit user method\ndisable-model-invocation: true\n---\nUser invoked method.\n', 'utf8');
  await writeFile(join(skills, 'model-only.md'), '---\nname: model-only\ndescription: Hidden from user catalog\nuser-invocable: false\n---\nModel method.\n', 'utf8');
  await writeFile(join(skills, 'broken.md'), '---\nname: broken\ndescription: Invalid invocation setting\nuser-invocable: maybe\n---\nInvalid method.\n', 'utf8');
}
const patch = join(root, 'data', 'extension overlay 中文.yml');
await writeFile(patch, '- id: session-title-llm\n  disabled: true\n', 'utf8');
let secret = '';
let cookie = '';
let child;
let socket;
const redact = value => String(value).replaceAll(secret || '[NO_SECRET]', '[REDACTED]').replaceAll(cookie || '[NO_COOKIE]', '[REDACTED]');
async function connect() {
  child = spawn(node, [join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), '--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], { cwd: workspaces[0], env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const authUrl = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('isolated official engine startup timed out')), 60000);
    const read = chunk => {
      output += chunk.toString();
      const target = (output.match(/https?:\/\/[^\s\x1b]+/g) || []).find(value => value.includes('token='));
      if (target) { secret = new URL(target).searchParams.get('token'); clearTimeout(timer); resolve(target); }
    };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`official engine exited ${code} ${redact(output)}`)); });
  });
  const origin = new URL(authUrl).origin;
  const target = new URL('/connect', origin);
  target.searchParams.set('token', secret); target.searchParams.set('interactions', 'answer');
  const response = await fetch(target, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  cookie = (response.headers.get('set-cookie') || '').split(';', 1)[0];
  await response.text();
  assert.ok(cookie);
  socket = new WebSocket(`${origin.replace('http:', 'ws:')}/api/remote.mux`, { headers: { cookie } });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ready stream timed out')), 10000);
    socket.on('message', data => { const frame = JSON.parse(data.toString()); if (frame.streamId === 'extension-events' && frame.value?.type === 'ready') { clearTimeout(timer); resolve(); } });
  });
  socket.send(JSON.stringify({ type: 'open', streamId: 'extension-events', endpoint: '$events', payload: { args: {} } }));
  await ready;
  return async (method, args = {}) => {
    const rpcId = crypto.randomUUID();
    const response = await fetch(`${origin}/api/${method}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }), signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.rpcId, rpcId);
    if (!value.result?.ok) throw new Error(`${value.result?.error?.code} ${value.result?.error?.message}`);
    return value.result.value;
  };
}
async function disconnect() {
  if (socket) { socket.terminate(); socket = undefined; }
  if (child && child.exitCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await exited;
  }
}
function inspectInventory(inventory) {
  assert.ok(Array.isArray(inventory.entries));
  assert.ok(inventory.entries.length > 0);
  const rows = [...inventory.entries, ...(inventory.agentPresets || []).flatMap(preset => preset.rows)];
  const disabled = rows.find(row => row.entryId === 'session-title-llm' || row.entryId?.endsWith(':session-title-llm'));
  assert.ok(disabled, 'external overlay target appears in actual inventory');
  assert.equal(disabled.enabled, false);
  return { hostEntries: inventory.entries.length, presets: inventory.agentPresets?.map(preset => ({ id: preset.id, rows: preset.rows.length })), disabledEntry: disabled };
}
try {
  let rpc = await connect();
  report.checks.push({ name: 'actual-plugin-inventory', ok: true, ...inspectInventory(await rpc('pluginInventory/list')) });
  const sessionIds = [];
  for (let index = 0; index < workspaces.length; index++) {
    const created = await rpc('session/create', { request: { cwd: workspaces[index] } });
    sessionIds.push(created.sessionId);
    const value = await rpc('skills/list', { request: { sessionId: created.sessionId } });
    assert.ok(value.skills.some(skill => skill.name === `scene-method-${index}`));
    assert.ok(!value.skills.some(skill => skill.name === `scene-method-${1 - index}`));
    assert.ok(!value.skills.some(skill => ['model-only', 'broken'].includes(skill.name)));
    const explicit = value.skills.find(skill => skill.name === 'user-only');
    assert.equal(explicit?.modelInvocable, false);
    assert.ok(explicit.path.startsWith(workspaces[index]));
    report.checks.push({ name: `session-skills-scene-${index}`, ok: true, sessionId: created.sessionId, skills: value.skills.filter(skill => ['user-only', `scene-method-${index}`].includes(skill.name)) });
  }
  await assert.rejects(rpc('skills/list', { request: { sessionId: crypto.randomUUID() } }), /session\/not-found/);
  report.checks.push({ name: 'missing-session-reports-error', ok: true });
  await disconnect();
  rpc = await connect();
  report.checks.push({ name: 'inventory-after-restart', ok: true, ...inspectInventory(await rpc('pluginInventory/list')) });
  const cold = await rpc('skills/list', { request: { sessionId: sessionIds[1] } });
  assert.ok(cold.skills.some(skill => skill.name === 'scene-method-1'));
  assert.ok(!cold.skills.some(skill => skill.name === 'scene-method-0'));
  report.checks.push({ name: 'persisted-cold-session-skills-after-restart', ok: true, count: cold.skills.length });
  report.outcome = 'passed';
} catch (error) {
  report.outcome = 'failed'; report.error = redact(error.stack || error);
} finally {
  await disconnect();
  report.finishedAt = new Date().toISOString();
  const output = join(evidenceRoot, '原生扩展接入-官方运行时-20261202.json');
  await writeFile(output, `${redact(JSON.stringify(report, null, 2))}\n`, 'utf8');
  console.log(JSON.stringify({ outcome: report.outcome, checks: report.checks.length, output }));
  process.exitCode = report.outcome === 'passed' ? 0 : 1;
}
