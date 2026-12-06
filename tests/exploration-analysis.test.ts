import test from 'node:test'
import assert from 'node:assert/strict'
import { initialData } from '../src/model/index.ts'
import { assertExplorationSessionDirectory, createExplorationDraft, explorationAnalysisMarker, explorationAnalysisMessage, prepareExplorationRun } from '../src/features/exploration/exploration.ts'
import { ledgerSender, messageKey } from '../src/features/mission/work-ledger.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

function fixture() {
  let data = initialData(TEST_PATHS.root)
  const item = createExplorationDraft({ id: 'research-1', question: '比较本地Agent记忆方案', scene: data.scenes[1], at: '2026-12-06T00:00:00Z' })
  data.explorations = [item]
  data = prepareExplorationRun(data, item.id, { mission: 'mission-1', session: 'session-1', request: 'first-request' }, item.createdAt).data
  return { data, item: data.explorations![0] }
}

test('二次分析绑定原研究会话，报告按请求分版且要求实际证据和落盘', () => {
  const { item } = fixture()
  const first = explorationAnalysisMessage(item, '  比较成本与局限  ', 'analysis-1', item.createdAt)
  const second = explorationAnalysisMessage(item, '补充反例', 'analysis-2', item.createdAt)
  assert.equal(first.id, messageKey(item.sessionId!, 'analysis-1'))
  assert.equal(first.sessionId, item.sessionId)
  assert.equal(first.sceneId, item.sceneId)
  assert.ok(first.text.startsWith(explorationAnalysisMarker(item.id)))
  const request = first.delivery!.args.request as { sessionId: string; requestId: string; mode: string; content: { text: string }[] }
  assert.equal(request.sessionId, item.sessionId)
  assert.equal(request.requestId, first.requestId)
  assert.equal(request.mode, 'queue')
  assert.equal(request.content[0].text, first.text)
  for (const phrase of [item.question, item.directory, '比较成本与局限', '二次分析-analysis-1.md', '来源URL', '没有落盘不能声称', '不覆盖其他版本']) assert.ok(first.text.includes(phrase), phrase)
  assert.ok(second.text.includes('二次分析-analysis-2.md'))
  assert.ok(!second.text.includes('二次分析-analysis-1.md'))
  assert.throws(() => explorationAnalysisMessage({ ...item, sessionId: undefined }, '问题', 'r', item.createdAt), /先启动/)
  assert.throws(() => explorationAnalysisMessage(item, ' ', 'r', item.createdAt), /6000/)
  assert.throws(() => explorationAnalysisMessage(item, '问'.repeat(6001), 'r', item.createdAt), /6000/)
  assert.throws(() => explorationAnalysisMessage(item, '问题', '../escape', item.createdAt), /标识无效/)
})

test('二次分析超时前先保存，重试复用同一报告和请求，已受理后不重发', async () => {
  const fixtureValue = fixture()
  let data = fixtureValue.data
  const message = explorationAnalysisMessage(fixtureValue.item, '继续比较', 'analysis-retry', fixtureValue.item.createdAt)
  let attempts = 0
  const send = ledgerSender(() => data, async transform => { data = transform(data) }, async (method, args) => {
    attempts++
    assert.equal(data.workLedger!.messages.length, 1, 'RPC前已经持久保存')
    assert.equal(method, 'session/prompt')
    assert.deepEqual(args, message.delivery!.args)
    if (attempts === 1) throw new Error('模拟断线，受理结果未知')
    return {}
  })
  await assert.rejects(send(message), /模拟断线/)
  assert.equal(data.workLedger!.messages[0].phase, 'uncertain')
  await send(data.workLedger!.messages[0])
  assert.equal(data.workLedger!.messages.length, 1)
  assert.equal(data.workLedger!.messages[0].phase, 'accepted')
  await send(message)
  assert.equal(attempts, 2)
  assert.equal(data.explorations![0].sessionId, fixtureValue.item.sessionId)
  assert.equal(data.missions.length, 1)
})

test('二次分析保存失败时不投递，不生成虚构文件记录', async () => {
  const { data, item } = fixture()
  const message = explorationAnalysisMessage(item, '继续比较', 'analysis-store-failed', item.createdAt)
  let invoked = false
  const send = ledgerSender(() => data, async () => { throw new Error('保存失败') }, async () => { invoked = true; return {} })
  await assert.rejects(send(message), /保存失败/)
  assert.equal(invoked, false)
  assert.equal(data.documents.length, 0)
  assert.equal(data.explorations!.length, 1)
})

test('研究草稿可指定独立目录，启动后改选目录不会迁移原会话', () => {
  const { data, item } = fixture()
  const draft = createExplorationDraft({ id: 'independent', question: '研究行业', scene: data.scenes[1], directory: TEST_PATHS.researchRoot, at: item.createdAt })
  assert.equal(draft.directory, TEST_PATHS.researchRoot)
  const changed = createExplorationDraft({ id: draft.id, question: draft.question, scene: data.scenes[1], directory: TEST_PATHS.movedRoot, previous: draft, at: item.createdAt })
  assert.equal(changed.directory, TEST_PATHS.movedRoot)
  const frozen = createExplorationDraft({ id: item.id, question: item.question, scene: data.scenes[1], directory: TEST_PATHS.movedRoot, previous: item, at: item.createdAt })
  assert.equal(frozen, item)
  assert.throws(() => createExplorationDraft({ id: 'relative', question: '研究', scene: data.scenes[1], directory: 'relative/work', at: item.createdAt }), /绝对目录/)
  assert.throws(() => createExplorationDraft({ id: 'upward', question: '研究', scene: data.scenes[1], directory: `${TEST_PATHS.root}/../other`, at: item.createdAt }), /绝对目录/)
})

test('二次分析先核对真实cwd，支持已核验的规范路径，拒绝未知或串到其他目录', () => {
  const { data, item } = fixture()
  assert.doesNotThrow(() => assertExplorationSessionDirectory(data, item, item.directory))
  assert.throws(() => assertExplorationSessionDirectory(data, item), /尚未核对/)
  assert.throws(() => assertExplorationSessionDirectory(data, item, TEST_PATHS.movedRoot), /不匹配/)
  data.sceneSessions = [{ id: item.sessionId!, sessionId: item.sessionId!, root: data.portableRoot, sceneId: item.sceneId, sceneDirectory: data.scenes.find(scene => scene.id === item.sceneId)!.directory, directory: item.directory, canonicalDirectory: TEST_PATHS.researchRoot, workspaceId: 'verified-workspace', status: 'verified' }]
  assert.doesNotThrow(() => assertExplorationSessionDirectory(data, item, TEST_PATHS.researchRoot))
  assert.throws(() => assertExplorationSessionDirectory(data, item, item.directory), /不匹配/)
  assert.throws(() => assertExplorationSessionDirectory({ ...data, missions: [] }, item, TEST_PATHS.researchRoot), /绑定已改变/)
})
