import { createRequire } from 'node:module';
import { join } from 'node:path';
import { cacheRoot, nodeExecutable, releaseRoot } from './build-layout.mjs';

const { layout } = await import('../integrations/portable-layout.mjs');
const engine = layout(releaseRoot).path('engine');
const workspace = join(cacheRoot, 'engine-test');
const node = nodeExecutable;
const require = createRequire(join(engine, 'package.json'));
const checks = [];

async function check(name, run) {
  const started = performance.now();
  try {
    const result = await run();
    checks.push({ name, ok: true, milliseconds: Math.round(performance.now() - started), ...result });
  } catch (error) {
    checks.push({ name, ok: false, milliseconds: Math.round(performance.now() - started), error: String(error.stack ?? error) });
  }
}

for (const name of ['koffi', 'node-pty', '@deepseek-ai/dsh-subprocess-local', 'protobufjs']) {
  await check(`load-${name}`, async () => {
    const loaded = require(name);
    return { path: require.resolve(name), exportedNames: Object.keys(loaded).slice(0, 8) };
  });
}

const { Context } = require('@deepseek-ai/cordis');
const { LocalSubprocessRuntime } = require('@deepseek-ai/dsh-subprocess-local');
const ctx = new Context();
let fiber;
try {
  fiber = await ctx.plugin(LocalSubprocessRuntime);
  await check('harness-managed-windows-subprocess', async () => {
    const handle = ctx.subprocess.spawn({
      argv: [node, '-e', 'process.stdout.write("DSH_NATIVE_OK")'],
      cwd: workspace,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
      graceMs: 1500,
      signal: AbortSignal.timeout(10000),
    });
    const result = await handle.done;
    const output = handle.collected.stdout.readFrom(0).text;
    const quiescent = await handle.waitForExit(AbortSignal.timeout(5000));
    if (result.exitCode !== 0 || output !== 'DSH_NATIVE_OK' || !quiescent) {
      throw new Error(JSON.stringify({ result, output, quiescent }));
    }
    return { result, output, quiescent };
  });
  await check('harness-managed-conpty-terminal', async () => {
    const handle = await ctx.subprocess.spawnTerminal({
      argv: [node, '-e', 'setTimeout(()=>{process.stdout.write("DSH_PTY_OK");process.exit(0)},150)'],
      cwd: workspace,
      rows: 24,
      cols: 80,
      terminalType: 'xterm-256color',
      graceMs: 1500,
      signal: AbortSignal.timeout(10000),
    });
    let output = '';
    handle.output.on('data', (chunk) => { output += chunk.toString(); });
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('terminal timed out')), 10000);
    });
    let result;
    try {
      result = await Promise.race([handle.done, timeout]);
    } finally {
      clearTimeout(timer);
      await handle.terminate();
    }
    if (result.exitCode !== 0 || !output.includes('DSH_PTY_OK')) {
      throw new Error(JSON.stringify({ result, output }));
    }
    return { result, output };
  });
} finally {
  await fiber?.dispose();
  await ctx.fiber.dispose();
}

const result = {
  checks,
  cleanupCompleted: true,
  activeResourcesAfterCleanup: process.getActiveResourcesInfo(),
};
if (process.send) {
  process.send(result, () => process.disconnect());
} else {
  console.log(JSON.stringify(result, null, 2));
}
