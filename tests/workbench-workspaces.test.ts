import test from 'node:test'
import assert from 'node:assert/strict'
import { initialData } from '../src/model/index.ts'
import { activeWorkbenchChat, validateWorkbenchChats, workbenchWorkspaceService } from '../src/features/chat/workbench-workspaces.ts'
import type { EngineRpc } from '../src/features/mission/scene-sessions.ts'
import { TEST_PATHS } from './variable.ts'

function fixture() {
  let data = initialData(TEST_PATHS.root), sequence = 0, fail = false, mismatch = false
  const sessions: { sessionId: string; cwd: string }[] = [], calls: string[] = []
  const rpc: EngineRpc = async <T>(method: string, args: Record<string, unknown>) => {
    calls.push(method)
    const request = args.request as { path: string; sessionId: string }
    if (method === 'workspace/create') return { workspace: { workspaceId: 'ws', path: `${TEST_PATHS.root}/research`, sessionIds: sessions.map(item => item.sessionId) } } as T
    if (method === 'session/create') {
      assert.ok(data.workbenchChats!.bindings.some(item => item.sessionId === request.sessionId && item.status === 'preparing'))
      if (!sessions.some(item => item.sessionId === request.sessionId)) sessions.push({ sessionId: request.sessionId, cwd: `${TEST_PATHS.root}/research` })
      if (fail) throw Error('reply lost')
      return { sessionId: request.sessionId } as T
    }
    return { items: mismatch ? sessions.map(item => ({ ...item, cwd: `${TEST_PATHS.root}/wrong` })) : sessions } as T
  }
  const bind = workbenchWorkspaceService(() => data, async change => { data = change(data) }, rpc, () => `binding-${++sequence}`)
  return { bind, read: () => data, calls, sessions, fail: (value: boolean) => { fail = value }, mismatch: () => { mismatch = true } }
}
test('每工作台新目录使用独立会话，核对实际 cwd 后生效，不迁移原任务', async () => {
  const f = fixture(), directory = `${TEST_PATHS.root}/research`
  const [first, same] = await Promise.all([f.bind('documents', 'original-doc', directory), f.bind('documents', 'original-doc', directory)])
  assert.equal(first.id, same.id)
  const second = await f.bind('review', 'original-review', directory)
  assert.notEqual(first.sessionId, second.sessionId)
  assert.equal(activeWorkbenchChat(f.read(), 'documents', 'original-doc')?.sessionId, first.sessionId)
  assert.equal(activeWorkbenchChat(f.read(), 'review', 'original-review')?.sessionId, second.sessionId)
  assert.equal(activeWorkbenchChat(f.read(), 'documents', 'another-document'), undefined)
  assert.equal(f.read().missions.length, 0)
  assert.equal(f.read().sceneSessions?.length || 0, 0)
  assert.doesNotThrow(() => validateWorkbenchChats(f.read().workbenchChats))
})
test('丢回执沿用已保存 sessionId，cwd 不符不启用；非法配置拒绝且保留记录', async () => {
  const f = fixture(), directory = `${TEST_PATHS.root}/research`
  f.fail(true)
  await assert.rejects(f.bind('drawing', 'drawing-session', directory), /reply lost/)
  const id = f.read().workbenchChats!.bindings[0].sessionId
  assert.equal(activeWorkbenchChat(f.read(), 'drawing', 'drawing-session'), undefined)
  f.fail(false); const recovered = await f.bind('drawing', 'drawing-session', directory)
  assert.equal(recovered.sessionId, id)
  assert.equal(f.read().workbenchChats!.bindings.length, 1)
  f.mismatch()
  await assert.rejects(f.bind('drawing', 'drawing-session', directory), /尚未核对/)
  assert.equal(f.read().workbenchChats!.bindings[1].active, false)
  assert.equal(f.read().workbenchChats!.bindings[0].active, true)
  await assert.rejects(f.bind('review', 's', '../escape'), /无效/)
  assert.throws(() => validateWorkbenchChats({ bindings: [], selections: { review: 'a\nb' } }), /损坏/)
})
