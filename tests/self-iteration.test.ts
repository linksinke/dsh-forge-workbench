import test from 'node:test'
import assert from 'node:assert/strict'
import { initialData, hydrate } from '../src/model/index.ts'
import { iterationService, iterationPrompt, reserveIteration, validateSelfIteration, type IterationProject } from '../src/features/self-iteration/self-iteration.ts'
import { ledgerSender } from '../src/features/mission/work-ledger.ts'
import type { EngineRpc, Persist } from '../src/features/mission/scene-sessions.ts'
import { TEST_PATHS } from './variable.ts'

const project: IterationProject = { source: `${TEST_PATHS.root}/source`, design: `${TEST_PATHS.root}/design`, build: `${TEST_PATHS.root}/build`, control: `${TEST_PATHS.root}/design/自我迭代` }
const at = '2026-12-06T12:00:00.000Z'
function fixture() {
  let data = initialData(TEST_PATHS.root)
  data.selfIteration = { project, runs: [] }
  data = reserveIteration(data, { id: 'one', goal: '优化启动', mode: 'change', at })
  const directory = `${TEST_PATHS.root}/build/development/self-iteration/one`, calls: { method: string; args: Record<string, unknown> }[] = []
  let members: string[] = [], failPrompt = false
  const persist: Persist = async change => { data = change(data) }
  const rpc: EngineRpc = async <T>(method: string, args: Record<string, unknown>) => {
    calls.push({ method, args })
    const request = args.request as Record<string, unknown> || {}
    if (method === 'workspace/create') return { workspace: { workspaceId: 'workspace-one', path: directory, sessionIds: [...members] } } as T
    if (method === 'session/create') { members = [String(request.sessionId)]; return { sessionId: request.sessionId } as T }
    if (method === 'session/list') return { items: members.map(sessionId => ({ sessionId, cwd: directory })) } as T
    if (method === 'session/prompt' && failPrompt) throw new Error('synthetic timeout')
    return {} as T
  }
  const current = () => data
  const prepare = async () => ({ directory, recordDirectory: `${project.control}/runs/one` })
  const service = iterationService({ current, persist, rpc, prepare, send: ledgerSender(current, persist, rpc) })
  return { get data() { return data }, set data(value) { data = value }, directory, calls, persist, rpc, prepare, service, fail(value: boolean) { failPrompt = value } }
}
test('旧状态兼容新增研发入口，迭代绑定固定保存且不改变程序工作区', () => {
  const before = initialData(TEST_PATHS.root), h = fixture()
  assert.deepEqual(validateSelfIteration(undefined), { runs: [] })
  assert.ok(hydrate(before, TEST_PATHS.root).navigationOrder.includes('self-iteration'))
  assert.equal(h.data.programWorkspace, before.programWorkspace)
  assert.deepEqual(h.data.selfIteration?.runs[0].project, project)
  const changed = { ...h.data, selfIteration: { ...h.data.selfIteration!, project: { ...project, source: `${project.source}/next` } } }
  assert.equal(changed.selfIteration.runs[0].project.source, project.source)
  assert.throws(() => reserveIteration(h.data, { id: 'one', goal: '重复', mode: 'change', at }), /已存在/)
  assert.throws(() => validateSelfIteration({ runs: [{ ...h.data.selfIteration!.runs[0], requestId: 'changed' }] }), /损坏/)
  assert.throws(() => validateSelfIteration({ runs: [{ ...h.data.selfIteration!.runs[0], id: undefined }] }), /损坏/)
})
test('候选准备、Workspace归属、会话及请求先保存后发送，成功重试不重复投递', async () => {
  const h = fixture()
  await Promise.all([h.service('one'), h.service('one')])
  const sent = h.calls.filter(call => call.method === 'session/prompt')
  assert.equal(sent.length, 1)
  assert.equal(h.data.selfIteration!.runs[0].directory, h.directory)
  assert.equal(h.data.selfIteration!.runs[0].workspaceId, 'workspace-one')
  assert.equal(h.data.workLedger!.messages[0].phase, 'accepted')
  const payload = JSON.stringify(sent[0].args)
  assert.ok(payload.includes('snapshot.json'))
  assert.ok(payload.includes('禁止修改原源码'))
  assert.ok(payload.includes('本次隔离副本'))
  await h.service('one')
  assert.equal(h.calls.filter(call => call.method === 'session/prompt').length, 1)
})
test('发送超时保存原载荷和身份，重新核对同会话请求，不创建新迭代', async () => {
  const h = fixture(); h.fail(true)
  await assert.rejects(h.service('one'), /timeout/)
  assert.equal(h.data.workLedger!.messages[0].phase, 'uncertain')
  const previous = JSON.stringify(h.calls.find(call => call.method === 'session/prompt')!.args)
  h.fail(false); await h.service('one')
  const sent = h.calls.filter(call => call.method === 'session/prompt')
  assert.equal(sent.length, 2)
  assert.equal(JSON.stringify(sent[1].args), previous)
  assert.equal(h.data.selfIteration!.runs.length, 1)
  assert.equal(h.data.selfIteration!.runs[0].sessionId, 'self-one')
})
test('准备结果无法保存或Workspace目录不符时不发送目标', async () => {
  const h = fixture(); let nativeCalls = 0
  const failing = iterationService({ current: () => h.data, persist: async () => { throw new Error('disk failure') }, rpc: h.rpc, prepare: async () => { nativeCalls++; return h.prepare() }, send: async () => { assert.fail('must not send') } })
  await assert.rejects(failing('one'), /disk failure/)
  assert.equal(nativeCalls, 1)
  assert.equal(h.calls.length, 0)
  const wrong = iterationService({ current: () => h.data, persist: h.persist, prepare: h.prepare, send: async () => { assert.fail('must not send') }, rpc: async <T>() => ({ workspace: { path: `${h.directory}/wrong` } }) as T })
  await assert.rejects(wrong('one'), /不一致/)
})
test('分析模式明确只读候选，缺准备和坏目录拒绝生成执行提示', () => {
  const h = fixture(), run = h.data.selfIteration!.runs[0]
  assert.throws(() => iterationPrompt(run), /尚未准备/)
  const prompt = iterationPrompt({ ...run, directory: h.directory, mode: 'analyze' })
  assert.match(prompt, /只分析和提出候选方案/)
  assert.match(prompt, /不自动合并或发布/)
  assert.throws(() => validateSelfIteration({ project: { ...project, source: '../source' }, runs: [] }), /损坏/)
})
