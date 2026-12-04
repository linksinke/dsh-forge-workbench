import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheRoot, evidenceRoot, nodeExecutable, releaseRoot } from './build-layout.mjs';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const { layout } = await import('../integrations/portable-layout.mjs');
const releasePaths = layout(releaseRoot);
const engine = releasePaths.path('engine');
const testRoot = join(cacheRoot, 'engine-test');
const evidence = evidenceRoot;
const node = nodeExecutable;
const moli = join(releasePaths.path('moli'), 'moli-v1.1.29-x86_64-pc-windows-msvc', 'moli.exe');
const require = createRequire(join(engine, 'package.json'));
const WebSocket = require('ws');
await mkdir(testRoot, { recursive: true });
await mkdir(evidence, { recursive: true });
process.env.DSH_HOME = join(testRoot, 'native-home');
process.env.TEMP = join(cacheRoot, 'tmp');
process.env.TMP = process.env.TEMP;
const report = { startedAt: new Date().toISOString(), node: process.version, native: [], moli: [] };

async function check(group, name, run) {
  const started = performance.now();
  try {
    const result = await run();
    report[group].push({ name, ok: true, milliseconds: Math.round(performance.now() - started), ...result });
  } catch (error) {
    report[group].push({ name, ok: false, milliseconds: Math.round(performance.now() - started), error: String(error.stack ?? error) });
  }
}

function run(file, args, timeout = 25000) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: testRoot, windowsHide: true, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = [];
    const errors = [];
    const timer = setTimeout(() => { child.kill(); reject(new Error('process timed out')); }, timeout);
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => errors.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      clearTimeout(timer);
      const result = { exitCode: code, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString('utf8') };
      if (code === 0) resolve(result);
      else reject(new Error(`process exited ${code}: ${result.stderr}`));
    });
  });
}

report.nativeHost = await new Promise((resolve) => {
  const worker = spawn(node, [join(scriptDirectory, 'runtime-native.mjs')], {
    cwd: testRoot,
    windowsHide: true,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let details;
  let forced = false;
  let errors = '';
  let timer = setTimeout(() => {
    forced = true;
    worker.kill();
  }, 25000);
  worker.stderr.on('data', (chunk) => { errors += chunk.toString(); });
  worker.on('message', (value) => {
    details = value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      forced = true;
      worker.kill();
    }, 5000);
  });
  worker.once('close', (exitCode) => {
    clearTimeout(timer);
    report.native = details?.checks ?? [{ name: 'native-worker', ok: false, error: errors }];
    resolve({
      cleanupCompleted: details?.cleanupCompleted ?? false,
      activeResourcesAfterCleanup: details?.activeResourcesAfterCleanup ?? [],
      exitedNaturallyWithin5Seconds: !forced,
      hostTerminationRequired: forced,
      exitCode,
      stderr: errors,
    });
  });
});

const requests = [];
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>DSH Forge browser fixture</title>
<style>body{font:20px Arial;background:#f1f5f9;color:#0f172a;padding:40px}main{background:white;max-width:680px;padding:32px;border-radius:20px}input,button{font:inherit;padding:12px;margin:6px}button{background:#235bdb;color:white;border:0;border-radius:8px}</style></head>
<body><main><h1>DSH Forge browser fixture</h1><p id="dynamic">initial</p><form id="form"><label for="note">Learning note</label><input id="note" name="note"><button id="save" type="submit">Save note</button></form><h2 id="result">Waiting</h2></main>
<script>document.getElementById('dynamic').textContent='JavaScript is active';document.getElementById('form').addEventListener('submit',async event=>{event.preventDefault();const note=document.getElementById('note').value;const response=await fetch('/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({note})});const result=await response.json();document.getElementById('result').textContent='Saved '+result.note;window.fixtureDone=true;});window.fixtureReady=true;</script></body></html>`;
const fixture = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  requests.push({ method: request.method, url: request.url, body });
  if (request.url === '/submit' && request.method === 'POST') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(body);
  } else {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  }
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;
let browserProcess;
let cdp;
try {
  await check('moli', 'binary-version', async () => {
    const result = await run(moli, ['--version']);
    return { version: result.stdout.toString('utf8').trim() };
  });
  await check('moli', 'mock-markdown-with-page-javascript', async () => {
    const result = await run(moli, ['fetch', '--mock', '--dump', 'markdown', '--wait', 'done', '--profile-dir', join(testRoot, 'moli-fetch-profile'), fixtureUrl]);
    const markdown = result.stdout.toString('utf8');
    if (!markdown.includes('JavaScript is active')) throw new Error('JavaScript mutation was absent from Markdown');
    await writeFile(join(evidence, 'Moli-页面提取.md'), markdown, 'utf8');
    return { markdown, stderr: result.stderr };
  });
  await check('moli', 'fetch-eval-local-form', async () => {
    const expression = `(async()=>{document.querySelector('#note').value='fetch automation';document.querySelector('#save').click();for(let index=0;index<100&&!window.fixtureDone;index++)await new Promise(resolve=>setTimeout(resolve,10));return document.querySelector('#result').textContent;})()`;
    const result = await run(moli, ['fetch', '--eval', expression, '--profile-dir', join(testRoot, 'moli-eval-profile'), fixtureUrl]);
    const text = result.stdout.toString('utf8').trim();
    if (text !== 'Saved fetch automation') throw new Error(`unexpected form result ${text}`);
    return { result: text };
  });
  const browserOrigin = await new Promise((resolve, reject) => {
    browserProcess = spawn(moli, ['serve', '--host', '127.0.0.1', '--port', '0', '--lazy', '--profile-dir', join(testRoot, 'moli-cdp-profile')], { cwd: testRoot, windowsHide: true, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    const timer = setTimeout(() => reject(new Error('Moli serve startup timed out')), 10000);
    const read = (chunk) => {
      text += chunk.toString();
      const match = text.match(/listening addr=(127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://${match[1]}`); }
    };
    browserProcess.stdout.on('data', read);
    browserProcess.stderr.on('data', read);
    browserProcess.once('error', reject);
  });
  await check('moli', 'cdp-discovery', async () => {
    const response = await fetch(`${browserOrigin}/json/version`);
    const version = await response.json();
    if (version['Moli-Version'] !== '1.1.29') throw new Error('unexpected Moli version');
    return { protocolVersion: version['Protocol-Version'], moliVersion: version['Moli-Version'], advertisedBrowser: version.Browser };
  });
  await check('moli', 'cdp-real-input-click-and-screenshot', async () => {
    const pages = await (await fetch(`${browserOrigin}/json/list`)).json();
    cdp = new WebSocket(pages[0].webSocketDebuggerUrl);
    const pending = new Map();
    let id = 0;
    cdp.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      const item = pending.get(message.id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result);
    });
    await new Promise((resolve, reject) => { cdp.once('open', resolve); cdp.once('error', reject); });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`${method} timed out`)); }, 10000);
      pending.set(requestId, { resolve, reject, timer });
      cdp.send(JSON.stringify({ id: requestId, method, params }));
    });
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Page.navigate', { url: fixtureUrl });
    const evaluate = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result?.value;
    };
    for (let index = 0; index < 100; index++) {
      if (await evaluate('Boolean(window.fixtureReady)')) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const document = await call('DOM.getDocument');
    const input = await call('DOM.querySelector', { nodeId: document.root.nodeId, selector: '#note' });
    await call('DOM.focus', { nodeId: input.nodeId });
    await call('Input.insertText', { text: 'CDP local automation' });
    const point = await evaluate(`(()=>{const rect=document.querySelector('#save').getBoundingClientRect();return{x:rect.x+rect.width/2,y:rect.y+rect.height/2,width:rect.width,height:rect.height};})()`);
    if (!point.width || !point.height) throw new Error('button has no geometry');
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    let result;
    for (let index = 0; index < 100; index++) {
      result = await evaluate(`document.querySelector('#result').textContent`);
      if (result === 'Saved CDP local automation') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (result !== 'Saved CDP local automation') throw new Error(`unexpected click result ${result}`);
    const screenshot = await call('Page.captureScreenshot', { format: 'png' });
    const image = Buffer.from(screenshot.data, 'base64');
    if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('screenshot is not PNG');
    const screenshotPath = join(evidence, 'Moli-自动化实测.png');
    await writeFile(screenshotPath, image);
    return { result, clickPoint: point, screenshotPath, screenshotBytes: image.length, methods: ['Page.navigate', 'DOM.getDocument', 'DOM.querySelector', 'DOM.focus', 'Input.insertText', 'Input.dispatchMouseEvent', 'Page.captureScreenshot'] };
  });
} catch (error) {
  report.moli.push({ name: 'browser-server', ok: false, error: String(error.stack ?? error) });
} finally {
  cdp?.terminate();
  browserProcess?.kill();
  await new Promise((resolve) => fixture.close(resolve));
  report.localFixtureRequests = requests;
  report.finishedAt = new Date().toISOString();
  report.outcome = [...report.native, ...report.moli].every((item) => item.ok) ? 'completed' : 'failed';
  if (report.nativeHost.hostTerminationRequired) {
    report.runtimeLimitation = 'Windows ConPTY output worker retains a MessagePort after Harness terminal termination and plugin disposal. The test host was terminated after five seconds. Use bounded shutdown for the managed engine process.';
  }
  await writeFile(join(evidence, '原生模块与Moli实测.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ outcome: report.outcome, nativeChecks: report.native.length, browserChecks: report.moli.length, runtimeLimitation: report.runtimeLimitation, report: join(evidence, '原生模块与Moli实测.json') }));
  process.exitCode = report.outcome === 'completed' ? 0 : 1;
}
