import assert from 'node:assert/strict'
import test from 'node:test'
import { hydrate, initialData, type Mission, type Task } from '../src/model/index.ts'
import { readNotification, withWorkNotifications } from '../src/features/notifications/work-notifications.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const root = TEST_PATHS.root
const time = '2026-12-02T01:00:00.000Z'
const mission = (values: Partial<Mission> = {}): Mission => ({ id: 'm', requestId: 'r', sessionId: 'session', title: '整理资料', goal: '形成报告', sceneId: 'daily', directory: root, mode: 'auto', status: 'queued', createdAt: time, updatedAt: time, ...values })
const task = (values: Partial<Task> = {}): Task => ({ id: 't', title: '整理笔记', detail: '', status: 'todo', sceneId: 'daily', createdAt: time, updatedAt: time, ...values })

test('目标调度与执行状态随数据更新记录，准备阶段和重复轮询不刷屏', () => {
  const empty = initialData(root)
  const queued = withWorkNotifications(empty, { ...empty, missions: [mission()] }, time)
  assert.equal(empty.notifications.length, 0)
  assert.equal(queued.notifications[0].event, 'scheduled')
  assert.equal(queued.notifications[0].read, false)
  const starting = withWorkNotifications(queued, { ...queued, missions: [mission({ status: 'starting' })] }, time)
  assert.equal(starting.notifications.length, 1)
  const running = withWorkNotifications(starting, { ...starting, missions: [mission({ status: 'running' })] }, time)
  assert.equal(running.notifications.length, 2)
  assert.equal(running.notifications[0].event, 'running')
  assert.equal(withWorkNotifications(running, { ...running }, time).notifications.length, 2)
  const bounced = withWorkNotifications(running, { ...running, missions: [mission()] }, time)
  assert.equal(bounced.notifications.length, 2)
})

test('同一目标新requestId作为新的执行，旧请求的已读通知保留', () => {
  const base = initialData(root)
  const first = withWorkNotifications(base, { ...base, missions: [mission({ status: 'running' })] }, time)
  const read = readNotification(first)
  const next = withWorkNotifications(read, { ...read, missions: [mission({ status: 'running', requestId: 'retry-2' })] }, time)
  assert.equal(next.notifications.length, 2)
  assert.equal(next.notifications[0].read, false)
  assert.equal(next.notifications[1].read, true)
  assert.notEqual(next.notifications[0].id, next.notifications[1].id)
})

test('执行结束与核验通过分开通知，重复核验不重复提醒', () => {
  const base = { ...initialData(root), missions: [mission({ status: 'running' })] }
  const ended = withWorkNotifications(base, { ...base, missions: [mission({ status: 'verify' })] }, time)
  assert.equal(ended.notifications[0].event, 'ended')
  assert.equal(ended.notifications[0].level, 'warning')
  const verifiedMission = mission({ status: 'verify', verification: { status: 'pass', checkedAt: time, summary: '报告内容已核验', files: [] } })
  const verified = withWorkNotifications(ended, { ...ended, missions: [verifiedMission] }, time)
  assert.equal(verified.notifications[0].event, 'verified')
  assert.equal(verified.notifications[0].level, 'success')
  assert.equal(verified.notifications.length, 2)
  const rechecked = withWorkNotifications(verified, { ...verified, missions: [{ ...verifiedMission, verification: { ...verifiedMission.verification!, checkedAt: 'later' } }] }, time)
  assert.equal(rechecked.notifications.length, 2)
})

test('失败、停止、交互与恢复分别提醒，核验失败不伪装成成功', () => {
  const base = { ...initialData(root), missions: [mission({ status: 'running' })] }
  for (const [status, event] of [['error', 'failed'], ['cancelled', 'stopped'], ['input', 'input'], ['recovering', 'recovering']] as const) {
    const data = withWorkNotifications(base, { ...base, missions: [mission({ status, lastError: '具体原因' })] }, time)
    assert.equal(data.notifications[0].event, event)
    assert.notEqual(data.notifications[0].level, 'success')
  }
  const failed = withWorkNotifications(base, { ...base, missions: [mission({ status: 'verify', verification: { status: 'fail', checkedAt: time, summary: '缺少输出文件', files: [] } })] }, time)
  assert.equal(failed.notifications[0].event, 'verification-failed')
  assert.match(failed.notifications[0].detail, /缺少输出文件/)
})

test('普通任务新增、开始和结束可追溯，修改标题不生成新通知', () => {
  const base = initialData(root)
  const added = withWorkNotifications(base, { ...base, tasks: [task()] }, time)
  const doing = withWorkNotifications(added, { ...added, tasks: [task({ status: 'doing', updatedAt: '2' })] }, time)
  const done = withWorkNotifications(doing, { ...doing, tasks: [task({ status: 'done', updatedAt: '3' })] }, time)
  assert.deepEqual(done.notifications.map(item => item.event), ['done', 'doing', 'todo'])
  const edited = withWorkNotifications(done, { ...done, tasks: [task({ status: 'done', title: '新标题', updatedAt: '4' })] }, time)
  assert.equal(edited.notifications.length, 3)
})

test('标记单条和全部已读不改任务状态、不生成额外通知', () => {
  const base = initialData(root)
  const data = withWorkNotifications(base, { ...base, missions: [mission()], tasks: [task()] }, time)
  const one = readNotification(data, data.notifications[0].id)
  assert.equal(one.notifications.filter(item => item.read).length, 1)
  assert.equal(data.notifications.every(item => !item.read), true)
  const all = withWorkNotifications(one, readNotification(one), time)
  assert.equal(all.notifications.every(item => item.read), true)
  assert.deepEqual(all.missions, data.missions)
  assert.equal(all.notifications.length, 2)
})

test('通知保留最近200条，重启恢复读状态并保留对象身份', () => {
  const base = initialData(root)
  const data = withWorkNotifications(base, { ...base, tasks: Array.from({ length: 205 }, (_, index) => task({ id: `t-${index}` })) }, time)
  assert.equal(data.notifications.length, 200)
  const read = readNotification(data, data.notifications[0].id)
  const restored = hydrate(read, TEST_PATHS.movedRoot)
  assert.equal(restored.notifications.length, 200)
  assert.deepEqual(restored.notifications, read.notifications)
  assert.equal(restored.notifications[0].read, true)
})

test('旧数据迁移不回放历史通知，损坏通知与重复ID拒绝载入', () => {
  const base = { ...initialData(root), missions: [mission({ status: 'verify' })] }
  const { notifications: ignored, ...legacy } = base
  assert.deepEqual(hydrate(legacy, root).notifications, [])
  const data = withWorkNotifications(initialData(root), base, time)
  assert.throws(() => hydrate({ ...data, notifications: [{ ...data.notifications[0], read: 'yes' }] }, root))
  assert.throws(() => hydrate({ ...data, notifications: [data.notifications[0], data.notifications[0]] }, root))
})

test('结束与核验结果在同一原子更新到达时只生成最终结果通知', () => {
  const base = { ...initialData(root), missions: [mission({ status: 'running' })] }
  const next = withWorkNotifications(base, { ...base, missions: [mission({ status: 'verify', verification: { status: 'pass', checkedAt: time, summary: '核验通过', files: [] } })] }, time)
  assert.equal(next.notifications.length, 1)
  assert.equal(next.notifications[0].event, 'verified')
})
