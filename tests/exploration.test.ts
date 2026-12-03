import test from 'node:test'
import assert from 'node:assert/strict'
import { hydrate, initialData, normalizeNavigationOrder } from '../src/model/index.ts'
import { explorationDirectory, explorationPrompt, prepareExplorationRun, validateExplorations, type Exploration } from '../src/features/exploration/exploration.ts'
import { routeMission } from '../src/features/mission/mission-routing.ts'
import { workingNavigationPages } from '../src/app/layout/navigation.ts'
import { missionPrompt } from '../src/features/mission/missions.ts'

function fixture() {
  const data = initialData('D:\\Forge'), scene = data.scenes[1]
  const item: Exploration = { id: 'research-1', title: 'Agent记忆', question: '哪些方法值得我学习？', sources: 'https://example.com/paper', horizon: '30', depth: 'deep', roles: ['scout','analyst','critic','coach'], sceneId: scene.id, directory: explorationDirectory(scene, 'research-1'), createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z' }
  data.explorations = [item]
  return { data, item }
}
test('old snapshots gain exploration records/navigation, portable root rebase keeps external directories', () => {
  const { data } = fixture(), original = initialData('D:\\Forge')
  delete original.explorations
  assert.deepEqual(hydrate(original, 'D:\\Forge').explorations, [])
  assert.ok(normalizeNavigationOrder(['home','chat','tasks']).includes('exploration'))
  const moved = hydrate(data, 'E:\\Portable')
  assert.match(moved.explorations![0].directory, /^E:\\Portable\\场景工作区/)
  data.explorations![0].directory = 'Z:\\研究目录'
  assert.equal(hydrate(data, 'E:\\Portable').explorations![0].directory, 'Z:\\研究目录')
})
test('research mission/session/request are reserved together and retry does not create a second run', () => {
  const { data } = fixture()
  const first = prepareExplorationRun(data,'research-1',{mission:'m',session:'s',request:'r'},'2026-12-03T00:00:00Z')
  assert.equal(data.missions.length,0)
  assert.equal(first.data.explorations![0].missionId,'m')
  assert.equal(first.data.explorations![0].sessionId,'s')
  const again = prepareExplorationRun(first.data,'research-1',{mission:'m2',session:'s2',request:'r2'},'2026-12-04T00:00:00Z')
  assert.equal(again.data,first.data); assert.equal(again.mission.requestId,'r'); assert.equal(again.data.missions.length,1)
  assert.throws(()=>prepareExplorationRun({...first.data,missions:[]},'research-1',{mission:'m2',session:'s2',request:'r2'},''),/绑定不一致/)
})
test('invalid roles, broken bindings and escaping directory ids are rejected', () => {
  const { data, item } = fixture()
  for(const roles of [['scout'],['scout','scout'],['scout','invented']]) assert.throws(()=>validateExplorations([{...item,roles}]),/数据损坏/)
  assert.throws(()=>validateExplorations([{...item,missionId:'m'}]),/数据损坏/)
  assert.throws(()=>explorationDirectory(data.scenes[0],'../../other'),/无效/)
  assert.throws(()=>validateExplorations([item,item]),/数据损坏/)
})
test('research contract requests real delegation, evidence, learning output and bounded non-invasive experiments', () => {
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
