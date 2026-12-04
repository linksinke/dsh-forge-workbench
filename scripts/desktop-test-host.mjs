import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { cacheRoot } from './build-layout.mjs';

const root = resolve(process.argv[2] ?? join(cacheRoot, 'desktop-test'));
await mkdir(join(root, 'data'), { recursive: true });
const requests = [];
const streams = new Set();
const { layout } = await import('../integrations/portable-layout.mjs');
const artifact = join(layout(root).path('scenes'), 'daily', 'desktop-proof.md');
const sse = value => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;
const server = createServer(async (request, response) => {
  if (request.method === 'GET') {
    if (request.url === '/fixture-status') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ root, artifact, requests }));
    } else {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><head><title>DSH Desktop Browser Fixture</title></head><body><h1>桌面浏览器验证资料</h1><p>MOLI_DESKTOP_PROOF</p><p>该页面用于本机工作台读取和文档导入回归。</p></body></html>');
    }
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const text = JSON.stringify(body.messages);
    const cancel = text.includes('CANCEL_DESKTOP_TEST');
    const alreadyWrote = body.messages.some(message => Array.isArray(message.content)
      && message.content.some(block => block.type === 'tool_result'));
    const writeTool = body.tools?.find(tool => tool.name === 'write');
    const toolCall = Boolean(writeTool && !alreadyWrote && !cancel);
    const number = requests.length + 1;
    requests.push({ number, path: request.url, model: body.model, tools: body.tools?.map(tool => tool.name), response: cancel ? 'pending-for-cancel' : toolCall ? 'write-tool' : 'final-text' });
    await writeFile(join(root, 'data', 'desktop-fixture-requests.json'), JSON.stringify(requests, null, 2), 'utf8');
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    response.write(sse({ type: 'message_start', message: { id: `desktop-${number}`, type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 24, output_tokens: 1 } } }));
    streams.add(response);
    response.once('close', () => streams.delete(response));
    if (toolCall) {
      response.write(sse({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `desktop-write-${number}`, name: writeTool.name, input: {} } }));
      response.write(sse({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: artifact, content: '# 桌面端到端验证\n\nDESKTOP_FILE_PROOF\n\n该文件由官方 Harness 的 write 工具在便携场景目录中写入。\n' }) } }));
    } else {
      response.write(sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
      response.write(sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: cancel ? 'CANCEL_DESKTOP_PENDING' : `DESKTOP_HARNESS_REPLY\n\n本机验证回合已完成。请检查产物 ${artifact}。` } }));
    }
    if (cancel) return;
    response.write(sse({ type: 'content_block_stop', index: 0 }));
    response.write(sse({ type: 'message_delta', delta: { stop_reason: toolCall ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 20 } }));
    response.end(sse({ type: 'message_stop' }));
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const patch = join(root, 'data', 'local-model.patch.yml');
await writeFile(patch, `- id: session-title-llm\n  disabled: true\n- id: llm-deepseek\n  config:\n    baseURL: ${origin}/anthropic\n    thinking: disabled\n    maxTokens: 1024\n    models:\n      - id: deepseek-flash\n        contextWindow: 65536\n`, 'utf8');
await writeFile(join(root, 'data', 'desktop-fixture.json'), JSON.stringify({ origin, patch, artifact, privateCredentialsUsed: false, paidModelRequests: 0 }, null, 2), 'utf8');
console.log(JSON.stringify({ origin, patch, artifact }));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  for (const stream of streams) stream.destroy();
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
