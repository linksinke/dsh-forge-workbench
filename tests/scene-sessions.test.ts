import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData, hydrate } from '../src/model/index.ts'
import { sceneSessionService, sameDirectory, bindingLabel, validateSceneSessions, type EngineRpc } from '../src/features/mission/scene-sessions.ts'
import { TEST_PATHS, v1Path, windowsPath } from './fixtures/paths.ts'

const canonicalDirectory = windowsPath(TEST_PATHS.externalRoot, 'canonical')

function fixture() {
  let state = initialData(TEST_PATHS.spacedRoot)
  const calls: { method: string; args: any }[] = []
  const ids = new Set<string>()
  let serial = 0, loseResponse = false, differentId = false, denyMembership = false, saveFailure = false
  const canonical = canonicalDirectory
  const rpc: EngineRpc = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    calls.push({ method, args })
    const request = args.request as Record<string, string>
    if (method === 'workspace/create') return { workspace: { workspaceId: 'workspace', path: canonical, sessionIds: denyMembership ? [] : [...ids] } } as T
    if (method === 'session/create') {
      const sessionId = differentId ? 'actual-session' : request.sessionId
      ids.add(sessionId)
      if (loseResponse) { loseResponse = false; throw new Error('响应丢失') }
      return { sessionId } as T
    }
    if (method === 'session/list') return { items: [...ids].map(sessionId => ({ sessionId, cwd: canonical })) } as T
    throw new Error(method)
  }
  const create = sceneSessionService(() => state, async change => { if (saveFailure) throw new Error('磁盘写失败'); state = change(state) }, rpc, () => `reserved-${++serial}`)
  return { create, calls, ids, get state() { return state }, set state(next) { state = next }, set loseResponse(v: boolean) { loseResponse = v }, set differentId(v: boolean) { differentId = v }, set denyMembership(v: boolean) { denyMembership = v }, set saveFailure(v: boolean) { saveFailure = v } }
}

test('各入口统一登记程序空间，以workspaceId建会话，核对canonical目录和成员', async () => {
  const f = fixture()
  for (const scene of f.state.scenes) await f.create(scene.id)
  assert.equal(f.ids.size, 4)
  assert.ok(f.calls.filter(c => c.method === 'workspace/create').every(c => c.args.request.path === v1Path.program(TEST_PATHS.spacedRoot)))
  assert.ok(f.state.sceneSessions?.every(b => b.scope === 'program'))
  const creates = f.calls.filter(c => c.method === 'session/create')
  assert.equal(creates.length, 4)
  for (const c of creates) { assert.equal(c.args.request.workspaceId, 'workspace'); assert.equal('cwd' in c.args.request, false) }
  assert.equal(f.state.sceneSessions?.every(b => b.status === 'verified' && b.canonicalDirectory === canonicalDirectory), true)
})

test('同入口并发共用一次创建，完成后主动新建仍生成新会话', async () => {
  const f = fixture()
  const [a, b] = await Promise.all([f.create('daily'), f.create('daily')])
  assert.equal(a.sessionId, b.sessionId)
  assert.equal(f.calls.filter(c => c.method === 'session/create').length, 1)
  assert.notEqual((await f.create('daily')).sessionId, a.sessionId)
})

test('会话创建响应丢失后用持久预留ID重试，不另开会话', async () => {
  const f = fixture(); f.loseResponse = true
  await assert.rejects(f.create('daily'), /响应丢失/)
  const pending = f.state.sceneSessions![0]
  assert.equal(pending.status, 'preparing')
  assert.equal((await f.create('daily')).sessionId, pending.sessionId)
  assert.equal(f.ids.size, 1)
})

test('采用官方实际返回ID；成员验证失败保留实际ID供恢复', async () => {
  const f = fixture(); f.differentId = true; f.denyMembership = true
  await assert.rejects(f.create('daily'), /尚未核对成功/)
  assert.equal(f.state.sceneSessions![0].sessionId, 'actual-session')
  assert.equal(f.state.sceneSessions![0].status, 'preparing')
  f.denyMembership = false
  await f.create('daily')
  assert.equal(f.state.sceneSessions![0].status, 'verified')
})

test('保存失败不登记空间；未保存目标目录也不创建', async () => {
  const f = fixture(); f.saveFailure = true
  await assert.rejects(f.create('daily'), /磁盘写失败/)
  assert.equal(f.calls.length, 0)
  f.saveFailure = false
  await assert.rejects(f.create('daily', windowsPath(TEST_PATHS.externalRoot, 'unsaved')), /尚未保存/)
  assert.equal(f.calls.length, 0)
})

test('学习目标按已保存子目录创建，不强制塞回场景根目录', async () => {
  const f = fixture()
  const directory = f.state.scenes[1].directory + '\\课程一'
  f.state.missions = [{ id: 'm', requestId: 'r', sessionId: 'reserved-m', title: '课程', goal: '研究', sceneId: 'learning', directory, mode: 'learning', status: 'queued', createdAt: '', updatedAt: '' }]
  await f.create('learning', directory, 'reserved-m')
  assert.equal(f.calls.find(c => c.method === 'workspace/create')?.args.request.path, directory)
  assert.equal(f.state.sceneSessions![0].sessionId, 'reserved-m')
})

test('登记期间场景目录改变时停止，不创建到过期目录', async () => {
  let state = initialData(TEST_PATHS.root)
  const calls: string[] = []
  const rpc: EngineRpc = async <T>(method: string): Promise<T> => {
    calls.push(method)
    state = { ...state, scenes: state.scenes.map(s => s.id === 'daily' ? { ...s, directory: TEST_PATHS.researchRoot } : s) }
    return { workspace: { workspaceId: 'w', path: TEST_PATHS.root, sessionIds: [] } } as T
  }
  const create = sceneSessionService(() => state, async change => { state = change(state) }, rpc, () => 'reserved')
  await assert.rejects(create('daily', state.scenes[0].directory), /目录已改变/)
  assert.deepEqual(calls, ['workspace/create'])
})

test('旧会话保留目录，便携根迁移后旧绑定不再标为已核对', async () => {
  const f = fixture(); const created = await f.create('daily')
  assert.match(bindingLabel(f.state, 'daily', created.sessionId, canonicalDirectory), /已核对/)
  const moved = hydrate(f.state, TEST_PATHS.movedRoot)
  assert.doesNotMatch(bindingLabel(moved, 'daily', created.sessionId, canonicalDirectory), /已核对/)
  assert.match(bindingLabel(moved, 'daily', 'legacy', moved.scenes[0].directory), /旧会话/)
  assert.match(bindingLabel(moved, 'daily', 'legacy', TEST_PATHS.projectRoot), /不同/)
})

test('Windows路径忽略大小写和尾斜线，POSIX仍区分大小写；损坏绑定拒绝加载', () => {
  assert.equal(sameDirectory('D:\\项目\\', 'd:/项目'), true)
  assert.equal(sameDirectory('/Work/A', '/work/a'), false)
  assert.throws(() => validateSceneSessions([{}]), /损坏/)
})

test('程序工作区自选目录生效且创建期间切换目录立即停止', async () => {
  const f=fixture();f.state={...f.state,programWorkspace:{directory:TEST_PATHS.projectRoot}}
  await f.create('daily')
  assert.equal(f.calls[0].args.request.path,TEST_PATHS.projectRoot)
  let state=initialData(TEST_PATHS.root), calls=0
  const rpc:EngineRpc=async <T>():Promise<T>=>{calls++;state={...state,programWorkspace:{directory:TEST_PATHS.resourcesRoot}};return {workspace:{workspaceId:'w',path:TEST_PATHS.root,sessionIds:[]}} as T}
  const create=sceneSessionService(()=>state,async fn=>{state=fn(state)},rpc,()=> 'id')
  await assert.rejects(create('daily'),/程序工作区目录已改变/)
  assert.equal(calls,1);assert.equal(state.sceneSessions?.[0].status,'preparing')
})

test('程序空间不因场景目录变化失效，历史会话绑定不迁移', async()=>{
  const f=fixture(),created=await f.create('daily'),before=f.state.sceneSessions![0]
  f.state={...f.state,scenes:f.state.scenes.map(s=>({...s,directory:TEST_PATHS.researchRoot})),programWorkspace:{directory:TEST_PATHS.documentsRoot}}
  assert.match(bindingLabel(f.state,'daily',created.sessionId,canonicalDirectory),/程序工作区.*已核对/)
  assert.deepEqual(f.state.sceneSessions![0],before)
})
