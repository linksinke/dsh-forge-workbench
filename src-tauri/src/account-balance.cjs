'use strict';
// DSHhub余额查询的独立后台适配：凭据只在此进程内使用，stdout仅输出白名单字段。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const ENDPOINT = 'https://api.deepseek.com/user/balance';
const decimal = value => typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) && value.length < 100;

function normalizeBalance(value, source = 'direct', checkedAt = Date.now()) {
  if (typeof value?.is_available !== 'boolean' || !Array.isArray(value.balance_infos)) throw Error('protocol');
  const currencies = new Set();
  const balances = value.balance_infos.map(info => {
    if (!/^[A-Z]{3}$/.test(info?.currency) || currencies.has(info.currency) || ![info.total_balance, info.granted_balance, info.topped_up_balance].every(decimal)) throw Error('protocol');
    currencies.add(info.currency);
    return { currency: info.currency, total: info.total_balance, granted: info.granted_balance, toppedUp: info.topped_up_balance };
  });
  if (!balances.length || balances.length > 10) throw Error('protocol');
  return { provider: 'DeepSeek', status: 'ready', source, checkedAt, available: value.is_available, balances };
}

async function readKey(home, engineEntry, environment = process.env) {
  let text;
  try {
    const filename = path.join(home, '.credentials.yaml');
    if ((await fs.stat(filename)).size > 1024 * 1024) throw Error('credentials');
    text = await fs.readFile(filename, 'utf8');
  } catch (error) { if (error.code !== 'ENOENT') throw Error('credentials'); }
  let key;
  if (text !== undefined) {
    try {
      const yaml = createRequire(engineEntry)('yaml');
      const document = yaml.parseDocument(text.replace(/^\uFEFF/, ''), { uniqueKeys: true, logLevel: 'silent' });
      if (document.errors.length) throw Error('credentials');
      const refs = document.toJS({ maxAliasCount: 20 })?.refs;
      if (refs && Object.hasOwn(refs, 'DEEPSEEK_API_KEY')) {
        if (typeof refs.DEEPSEEK_API_KEY !== 'string') throw Error('credentials');
        key = refs.DEEPSEEK_API_KEY;
      }
    } catch { throw Error('credentials'); }
  }
  // 与DSHhub一致：当前工作台的已保存引用优先，环境变量回退。不借用其他应用密钥。
  if (key === undefined) key = environment.DEEPSEEK_API_KEY;
  if (key == null || key === '') return null;
  if (typeof key !== 'string' || /\s/.test(key) || key.length > 4096) throw Error('credentials');
  return key;
}

async function boundedJson(response) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body || []) {
    bytes += chunk.byteLength;
    if (bytes > 64 * 1024) throw Error('protocol');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function queryBalance({ home, engineEntry, environment, fetchImpl = fetch }) {
  const failure = (code, message) => ({ provider: 'DeepSeek', status: code === 'not-configured' ? 'not-configured' : 'error', checkedAt: Date.now(), source: 'direct', code, message });
  let key;
  try { key = await readKey(home, engineEntry, environment); }
  catch { return failure('credentials', '无法读取当前引擎凭据，请检查模型设置'); }
  if (!key) return failure('not-configured', '当前工作台未配置 DEEPSEEK_API_KEY，请在引擎模型设置中配置');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetchImpl(ENDPOINT, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, redirect: 'error', signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return failure('http-' + response.status, response.status === 401 || response.status === 403 ? '凭据无效或无查询权限，请检查 DeepSeek API Key' : response.status === 429 ? '查询过于频繁，请稍后刷新' : '余额查询失败（HTTP ' + response.status + '）');
    }
    try { return normalizeBalance(await boundedJson(response)); }
    catch { return failure('protocol', '服务商未返回可识别的余额数据'); }
  } catch { return failure(controller.signal.aborted ? 'timeout' : 'network', controller.signal.aborted ? '余额查询超时，请稍后重试' : '无法连接 DeepSeek 余额服务，请检查网络'); }
  finally { clearTimeout(timer); }
}
module.exports = { normalizeBalance, readKey, queryBalance };
