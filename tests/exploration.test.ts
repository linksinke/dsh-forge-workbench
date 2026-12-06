import test from 'node:test'
import assert from 'node:assert/strict'
import { hydrate, initialData, normalizeNavigationOrder } from '../src/model/index.ts'
import { createExplorationDraft, explorationConversationContract, explorationDirectory, explorationPrompt, prepareExplorationRun, validateExplorations, type Exploration } from '../src/features/exploration/exploration.ts'
import { routeMission } from '../src/features/mission/mission-routing.ts'
import { workingNavigationPages } from '../src/app/layout/navigation.ts'
import { missionPrompt } from '../src/features/mission/missions.ts'
import { TEST_PATHS, windowsPath } from './fixtures/paths.ts'

function fixture() {
  const data = initialData(TEST_PATHS.root), scene = data.scenes[1]
  const item: Exploration = { id: 'research-1', title: 'Agent记忆', question: '哪些方法值得我学习？', sources: 'https://example.com/paper', horizon: '30', depth: 'deep', roles: ['scout','analyst','critic','coach'], sceneId: scene.id, directory: explorationDirectory(scene, 'research-1'), createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z' }
  data.explorations = [item]
  return { data, item }
}
test('一句开场自动提炼标题、默认分工与目录，已有草稿和运行身份保持', () => {
  const { data, item } = fixture(), scene = data.scenes[0]
  const draft = createExplorationDraft({ id: 'industry-1', question: '  研究养老行业\n拆解机会和风险  ', scene, at: item.createdAt })
  assert.equal(draft.title, '研究养老行业')
  assert.equal(draft.question, '研究养老行业\n拆解机会和风险')
  assert.equal(draft.sources, '')
  assert.deepEqual(draft.roles, ['scout','analyst','critic','coach'])
  assert.equal(draft.directory, explorationDirectory(scene, 'industry-1'))
  const edited = createExplorationDraft({ id: item.id, question: '新的追问', scene, at: '2026-12-04T00:00:00Z', previous: item })
  assert.equal(edited.directory, item.directory)
  assert.equal(edited.sceneId, item.sceneId)
  assert.equal(edited.createdAt, item.createdAt)
  const running = { ...item, missionId: 'm', sessionId: 's' }
  assert.equal(createExplorationDraft({ id: 'unused', question: '不能覆盖绑定', scene, at: item.createdAt, previous: running }), running)
  assert.throws(() => createExplorationDraft({ id: 'empty', question: '  ', scene, at: item.createdAt }), /说说/)
  assert.throws(() => createExplorationDraft({ id: 'long', question: '问'.repeat(6001), scene, at: item.createdAt }), /6000/)
  for (const phrase of ['行业','检索来源→拆解结构→分析判断→应用验证','关键歧义','不伪造协作']) assert.ok(explorationConversationContract.includes(phrase))
})
test('旧快照补齐探索记录与导航，便携根目录迁移保留外部目录', () => {
  const { data } = fixture(), original = initialData(TEST_PATHS.root)
  delete original.explorations
  assert.deepEqual(hydrate(original, TEST_PATHS.root).explorations, [])
  assert.ok(normalizeNavigationOrder(['home','chat','tasks']).includes('exploration'))
  const moved = hydrate(data, TEST_PATHS.movedRoot)
  assert.ok(moved.explorations![0].directory.startsWith(windowsPath(TEST_PATHS.movedRoot, '场景工作区')))
  data.explorations![0].directory = TEST_PATHS.researchRoot
  assert.equal(hydrate(data, TEST_PATHS.movedRoot).explorations![0].directory, TEST_PATHS.researchRoot)
})
test('研究目标、会话与请求一并预留，重试不创建第二次运行', () => {
  const { data } = fixture()
  const first = prepareExplorationRun(data,'research-1',{mission:'m',session:'s',request:'r'},'2026-12-03T00:00:00Z')
  assert.equal(data.missions.length,0)
  assert.equal(first.data.explorations![0].missionId,'m')
  assert.equal(first.data.explorations![0].sessionId,'s')
  const again = prepareExplorationRun(first.data,'research-1',{mission:'m2',session:'s2',request:'r2'},'2026-12-04T00:00:00Z')
  assert.equal(again.data,first.data); assert.equal(again.mission.requestId,'r'); assert.equal(again.data.missions.length,1)
  assert.throws(()=>prepareExplorationRun({...first.data,missions:[]},'research-1',{mission:'m2',session:'s2',request:'r2'},''),/绑定不一致/)
})
test('拒绝无效角色、损坏的绑定与越界目录标识', () => {
  const { data, item } = fixture()
  for(const roles of [['scout'],['scout','scout'],['scout','invented']]) assert.throws(()=>validateExplorations([{...item,roles}]),/数据损坏/)
  assert.throws(()=>validateExplorations([{...item,missionId:'m'}]),/数据损坏/)
  assert.throws(()=>explorationDirectory(data.scenes[0],'../../other'),/无效/)
  assert.throws(()=>validateExplorations([item,item]),/数据损坏/)
})
test('研究约定要求真实协作、来源证据、学习产出及有界非侵入实验', () => {
  const { item, data } = fixture(), prompt = explorationPrompt(item,'2026-12-02T23:00:00Z')
  for(const word of ['2026年12月3日','最近30天','同时最多3个','不伪造协作','来源证据.md','学习路线.md','最小实验.md','协作记录.md','不自动安装']) assert.ok(prompt.includes(word),word)
  assert.equal(routeMission(data,'前沿探索一些新的Agent方案','auto').mode,'exploration')
  const next = prepareExplorationRun(data,item.id,{mission:'m',session:'s',request:'r'},item.createdAt).data
  assert.ok(missionPrompt(next.missions[0]).includes('通过自然对话持续承接'))
  next.missions[0].status='running'
  assert.ok(workingNavigationPages(next,[]).includes('exploration'))
  next.missions[0].status='verify'
  assert.equal(workingNavigationPages(next,[]).includes('exploration'),false)
})
