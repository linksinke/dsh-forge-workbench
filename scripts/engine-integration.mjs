import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheRoot, evidenceRoot, nodeExecutable, releaseRoot } from './build-layout.mjs';

const { layout } = await import('../integrations/portable-layout.mjs');
const engine = layout(releaseRoot).path('engine');
const testRoot = join(cacheRoot, 'engine-test');
const node = nodeExecutable;
const require = createRequire(join(engine, 'package.json'));
const WebSocket = require('ws');
await mkdir(join(testRoot, 'workspace'), { recursive: true });
await mkdir(join(testRoot, 'appdata'), { recursive: true });
const env = {};
for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
  if (process.env[name]) env[name] = process.env[name];
}
Object.assign(env, {
  DSH_HOME: join(testRoot, 'home'),
  DSH_TELEMETRY_DISABLED: '1',
  TEMP: join(cacheRoot, 'tmp'),
  TMP: join(cacheRoot, 'tmp'),
  APPDATA: join(testRoot, 'appdata'),
  LOCALAPPDATA: join(testRoot, 'appdata'),
  NO_COLOR: '1',
});
const startedAt = performance.now();
const report = { startedAt: new Date().toISOString(), node: process.version, checks: [], startup: [], timings: {} };
let secret = '';
let cookie = '';
let socket;
const safe = (value) => String(value).replaceAll(secret || '[NO_TOKEN]', '[REDACTED]').replaceAll(cookie || '[NO_COOKIE]', '[REDACTED]');
const child = spawn(node, [join(engine, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  cwd: join(testRoot, 'workspace'), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
try {
  const authUrl = await new Promise((resolve, reject) => {
    let combined = '';
    const timer = setTimeout(() => reject(new Error('engine startup exceeded 40 seconds')), 40000);
    const read = (chunk) => {
      combined += chunk.toString();
      const urls = combined.match(/https?:\/\/[^\s\x1b]+/g) ?? [];
      const target = urls.find((url) => url.includes('token='));
      if (target) {
        clearTimeout(timer);
        secret = new URL(target).searchParams.get('token') ?? '';
        report.startup = safe(combined).split(/\r?\n/).filter(Boolean);
        report.timings.addressReadyMs = Math.round(performance.now() - startedAt);
        resolve(target);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`engine exited ${code}: ${safe(combined)}`)); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
  });
  const origin = new URL(authUrl).origin;
  report.origin = origin;
  const target = new URL('/connect', origin);
  target.searchParams.set('token', secret);
  target.searchParams.set('interactions', 'answer');
  const exchange = await fetch(target, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  report.timings.authenticatedMs = Math.round(performance.now() - startedAt);
  cookie = (exchange.headers.get('set-cookie') ?? '').split(';', 1)[0];
  report.checks.push({ name: 'connect', status: exchange.status, location: exchange.headers.get('location'), hasCookie: Boolean(cookie) });
  await exchange.text();
  socket = new WebSocket(`${origin.replace('http:', 'ws:')}/api/remote.mux`, { headers: { cookie } });
  const frames = [];
  socket.on('message', (data) => frames.push(JSON.parse(data.toString())));
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.send(JSON.stringify({ type: 'open', streamId: 'events-1', endpoint: '$events', payload: { args: {} } }));
  const waitFrame = async (predicate) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const frame = frames.find(predicate);
      if (frame) return frame;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('expected stream frame timed out');
  };
  const ready = await waitFrame((frame) => frame.streamId === 'events-1');
  report.timings.eventsReadyMs = Math.round(performance.now() - startedAt);
  report.checks.push({ name: 'events-ready', frame: { ...ready, value: { ...ready.value, clientId: '[REDACTED]', host: { home: '[HOST_HOME]' } } } });
  const rpc = async (method, args) => {
    const response = await fetch(`${origin}/api/${method}`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } }),
    });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body };
  };
  report.checks.push({ name: 'list-before', ...await rpc('session/list', { _request: {} }) });
  const created = await rpc('session/create', { request: { cwd: join(testRoot, 'workspace') } });
  report.checks.push({ name: 'create', ...created });
  const sessionId = created.body?.result?.value?.sessionId;
  if (!sessionId) throw new Error('session/create returned no sessionId');
  socket.send(JSON.stringify({ type: 'open', streamId: 'follow-1', endpoint: 'session/follow', payload: { args: { request: { address: { kind: 'session', sessionId }, assistantStream: true, maxMessages: 20 } } } }));
  const snapshot = await waitFrame((frame) => frame.streamId === 'follow-1');
  report.checks.push({ name: 'follow-snapshot', frame: snapshot });
  report.checks.push({ name: 'rename', ...await rpc('session/rename', { request: { sessionId, title: 'DSH Forge isolated integration test' } }) });
  report.checks.push({ name: 'cancel-idle', ...await rpc('session/cancel', { request: { sessionId } }) });
  report.checks.push({ name: 'list-after', ...await rpc('session/list', { _request: {} }) });
  report.checks.push({ name: 'history', ...await rpc('session/events', { request: { address: { kind: 'session', sessionId }, maxMessages: 20 } }) });
  report.checks.push({ name: 'prompt-rejects-blank-before-model', ...await rpc('session/prompt', { request: { requestId: crypto.randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: '   ' }] } }) });
  socket.send(JSON.stringify({ type: 'cancel', streamId: 'follow-1' }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const countAfterCancel = frames.filter((frame) => frame.streamId === 'follow-1').length;
  await rpc('session/rename', { request: { sessionId, title: 'DSH Forge renamed after stream cancellation' } });
  await new Promise((resolve) => setTimeout(resolve, 200));
  report.checks.push({ name: 'follow-cancel', subsequentFrames: frames.filter((frame) => frame.streamId === 'follow-1').length - countAfterCancel, terminalFrameExpected: false, source: 'packages/api/gateway/src/stream-server.ts:307-315' });
  socket.send(JSON.stringify({ type: 'open', streamId: 'follow-2', endpoint: 'session/follow', payload: { args: { request: { address: { kind: 'session', sessionId }, maxMessages: 20 } } } }));
  const reopened = await waitFrame((frame) => frame.streamId === 'follow-2');
  report.checks.push({ name: 'follow-reopened-with-fresh-snapshot', frameType: reopened.value?.type, cursor: reopened.value?.cursor });
  await new Promise((resolve) => { socket.once('close', resolve); socket.close(); });
  report.checks.push({ name: 'peer-revoked-after-mux-close', ...await rpc('session/list', { _request: {} }) });
  report.outcome = 'completed';
} catch (error) {
  report.outcome = 'failed';
  report.error = safe(error.stack ?? error);
} finally {
  socket?.terminate();
  child.kill();
  report.finishedAt = new Date().toISOString();
  const output = join(evidenceRoot, '引擎集成测试.json');
  await writeFile(output, safe(JSON.stringify(report, null, 2)) + '\n', 'utf8');
  console.log(JSON.stringify({ outcome: report.outcome, checks: report.checks.length, report: output }));
  process.exitCode = report.outcome === 'completed' ? 0 : 1;
}
