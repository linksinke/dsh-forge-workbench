import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheRoot, evidenceRoot, nodeExecutable, releaseRoot } from './build-layout.mjs';

const { layout } = await import('../integrations/portable-layout.mjs');
const engine = layout(releaseRoot).path('engine');
const testRoot = join(cacheRoot, 'engine-model-test');
const node = nodeExecutable;
const require = createRequire(join(engine, 'package.json'));
const WebSocket = require('ws');
await mkdir(join(testRoot, 'workspace'), { recursive: true });
await mkdir(join(testRoot, 'appdata'), { recursive: true });
const requests = [];
const responses = new Set();
const sse = (value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;
const model = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const number = requests.length + 1;
  requests.push({ path: request.url, model: body.model, streaming: body.stream, messages: body.messages.length });
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  response.write(sse({ type: 'message_start', message: { id: `local-message-${number}`, model: body.model, usage: { input_tokens: 12, output_tokens: 1 } } }));
  response.write(sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
  responses.add(response);
  response.once('close', () => responses.delete(response));
  if (number === 1) {
    setTimeout(() => {
      response.write(sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'LOCAL_HARNESS_REPLY' } }));
      response.write(sse({ type: 'content_block_stop', index: 0 }));
      response.write(sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }));
      response.end(sse({ type: 'message_stop' }));
    }, 250);
  } else {
    response.write(sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'LOCAL_CANCEL_PENDING' } }));
  }
});
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
const modelUrl = `http://127.0.0.1:${model.address().port}/anthropic`;
const patch = join(testRoot, 'local-model.patch.yml');
await writeFile(patch, '- id: session-title-llm\n  disabled: true\n- id: llm-deepseek\n  config:\n    baseURL: ' + modelUrl + '\n    thinking: disabled\n    maxTokens: 1024\n    models:\n      - id: deepseek-flash\n        contextWindow: 65536\n', 'utf8');
const env = {};
for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
  if (process.env[name]) env[name] = process.env[name];
}
Object.assign(env, {
  DSH_HOME: join(testRoot, 'home'), DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'local-fixture-placeholder',
  DEEPSEEK_BASE_URL: modelUrl, TEMP: join(cacheRoot, 'tmp'), TMP: join(cacheRoot, 'tmp'),
  APPDATA: join(testRoot, 'appdata'), LOCALAPPDATA: join(testRoot, 'appdata'), NO_COLOR: '1',
});
const report = { startedAt: new Date().toISOString(), modelSource: 'loopback deterministic Messages fixture', privateCredentialsUsed: false, paidModelRequests: 0, checks: [] };
let secret = '';
let cookie = '';
let socket;
const safe = (value) => String(value).replaceAll(secret || '[NO_TOKEN]', '[REDACTED]').replaceAll(cookie || '[NO_COOKIE]', '[REDACTED]');
const child = spawn(node, [join(engine, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), '--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  cwd: join(testRoot, 'workspace'), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
try {
  const authUrl = await new Promise((resolve, reject) => {
    let combined = '';
    const timer = setTimeout(() => reject(new Error('engine startup exceeded 60 seconds')), 60000);
    const read = (chunk) => {
      combined += chunk.toString();
      const target = (combined.match(/https?:\/\/[^\s\x1b]+/g) ?? []).find((url) => url.includes('token='));
      if (target) { clearTimeout(timer); secret = new URL(target).searchParams.get('token') ?? ''; resolve(target); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`engine exited ${code}: ${safe(combined)}`)); });
    child.once('error', reject);
  });
  const origin = new URL(authUrl).origin;
  const target = new URL('/connect', origin);
  target.searchParams.set('token', secret);
  target.searchParams.set('interactions', 'answer');
  const exchange = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  cookie = (exchange.headers.get('set-cookie') ?? '').split(';', 1)[0];
  await exchange.text();
  socket = new WebSocket(`${origin.replace('http:', 'ws:')}/api/remote.mux`, { headers: { cookie } });
  const frames = [];
  socket.on('message', (data) => frames.push(JSON.parse(data.toString())));
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const wait = async (predicate, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const result = await predicate();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw new Error('condition timed out');
  };
  const rpc = async (method, request) => {
    const response = await fetch(`${origin}/api/${method}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000), body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args: { request } } }) });
    const envelope = await response.json();
    if (!envelope.result.ok) throw new Error(`${method}: ${JSON.stringify(envelope.result.error)}`);
    return envelope.result.value;
  };
  socket.send(JSON.stringify({ type: 'open', streamId: 'events', endpoint: '$events', payload: { args: {} } }));
  await wait(() => frames.find((frame) => frame.streamId === 'events' && frame.value?.type === 'ready'));
  const { sessionId } = await rpc('session/create', { cwd: join(testRoot, 'workspace') });
  socket.send(JSON.stringify({ type: 'open', streamId: 'follow', endpoint: 'session/follow', payload: { args: { request: { address: { kind: 'session', sessionId }, assistantStream: true } } } }));
  await wait(() => frames.find((frame) => frame.streamId === 'follow' && frame.value?.type === 'snapshot'));
  const prompt = { sessionId, requestId: crypto.randomUUID(), mode: 'queue', content: [{ type: 'text', text: 'Reply with the deterministic fixture answer.' }], clientTimeZone: 'Asia/Shanghai' };
  const accepted = await rpc('session/prompt', prompt);
  const completed = await rpc('session/wait', { sessionId, timeoutMs: 15000 });
  const page = await rpc('session/events', { address: { kind: 'session', sessionId }, maxMessages: 50 });
  if (!JSON.stringify(page).includes('LOCAL_HARNESS_REPLY')) throw new Error(`durable reply absent: ${JSON.stringify(page)}`);
  const streamFrames = frames.filter((frame) => frame.streamId === 'follow' && frame.value?.type === 'assistant-stream');
  if (!streamFrames.length) throw new Error('assistant-stream frames absent');
  report.checks.push({ name: 'prompt-stream-and-durable-completion', accepted, waitReason: completed.reason, finalState: completed.state, assistantStreamFrames: streamFrames.length, eventTypes: page.records.map((record) => record.event.type), durableReplyFound: true });
  const before = requests.length;
  await rpc('session/prompt', prompt);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const afterPage = await rpc('session/events', { address: { kind: 'session', sessionId }, maxMessages: 50 });
  const requestOccurrences = afterPage.records.filter((record) => record.event.type === 'user/message' && JSON.stringify(record.event.data).includes(prompt.requestId)).length;
  if (requests.length !== before || requestOccurrences !== 1) throw new Error('duplicate prompt was not deduplicated');
  report.checks.push({ name: 'stable-request-id-deduplication', modelRequestsBefore: before, modelRequestsAfter: requests.length, durableUserOccurrences: requestOccurrences });
  const second = { ...prompt, requestId: crypto.randomUUID(), content: [{ type: 'text', text: 'Wait for cancellation.' }] };
  await rpc('session/prompt', second);
  await wait(() => requests.length > before);
  const running = await rpc('session/state', { sessionId });
  const cancelled = await rpc('session/cancel', { sessionId });
  const stopped = await rpc('session/wait', { sessionId, timeoutMs: 15000 });
  if (stopped.state.running) throw new Error('cancelled session is still running');
  report.checks.push({ name: 'cancel-active-local-model', before: running, accepted: cancelled, stoppingReason: stopped.reason, after: stopped.state });
  report.streamFrameTypes = frames.filter((frame) => frame.streamId === 'follow').map((frame) => ({ type: frame.value?.type, event: frame.value?.event?.type, frame: frame.value?.frame?.type }));
  report.wireSamples = {
    userMessages: page.records.filter((record) => record.event.type === 'user/message'),
    assistantMessage: page.records.find((record) => record.event.type === 'assistant/message'),
    assistantStream: streamFrames,
  };
  report.outcome = 'completed';
} catch (error) {
  report.outcome = 'failed';
  report.error = safe(error.stack ?? error);
} finally {
  socket?.terminate();
  child.kill();
  for (const response of responses) response.destroy();
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  report.modelRequests = requests;
  report.finishedAt = new Date().toISOString();
  await writeFile(join(evidenceRoot, 'Harness本地模型端到端测试.json'), safe(JSON.stringify(report, null, 2)) + '\n', 'utf8');
  console.log(JSON.stringify({ outcome: report.outcome, checks: report.checks.length, report: join(evidenceRoot, 'Harness本地模型端到端测试.json') }));
  process.exitCode = report.outcome === 'completed' ? 0 : 1;
}
