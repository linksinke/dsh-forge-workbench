import assert from 'node:assert/strict'
import test from 'node:test'
import { completionUpdates, formatBytes, formatPercent, formatUptime, memoryPercent, sessionSummary, type RuntimeSnapshot, type SessionSnapshot } from '../src/lib/statusbar-model.ts'
import type { WorkNotification } from '../src/model/index.ts'

const engine = { status: 'running', connected: true, generation: 2 }
const synced: SessionSnapshot = { loaded: true, syncing: false, lastSync: 100_000, generation: 2 }

test('底栏会话数量来自同一官方快照，未知与真实零分开', () => {
  assert.deepEqual(sessionSummary([], { loaded: false, syncing: true }, engine, 100_000), { stale: true, total: null, running: null })
  assert.deepEqual(sessionSummary([], synced, engine, 100_001), { stale: false, total: 0, running: 0 })
  const sessions = [{ running: true }, { running: false }, { running: true }]
  assert.deepEqual(sessionSummary(sessions, synced, engine, 100_001), { stale: false, total: 3, running: 2 })
  assert.equal(sessions.length, 3)
})

test('断线、超时、错误与引擎代次变化使旧会话统计失效', () => {
  for (const [snapshot, status, time] of [
    [synced, { ...engine, status: 'stopped' }, 100_001],
    [synced, { ...engine, connected: false }, 100_001],
    [synced, { ...engine, generation: 3 }, 100_001],
    [{ ...synced, error: '请求失败' }, engine, 100_001],
    [synced, engine, 112_001], [synced, engine, 99_999],
    [{ ...synced, lastSync: NaN }, engine, 100_001],
  ] as const) {
    assert.equal(sessionSummary([{ running: true }], snapshot, status, time).total, null)
  }
})

test('运行时长保留累计小时，不把未知当零；有效零可显示', () => {
  assert.equal(formatUptime(90_061), '25:01:01')
  assert.equal(formatUptime(0), '00:00:00')
  assert.equal(formatUptime(3661.9), '01:01:01')
  for (const value of [undefined, null, NaN, Infinity, -1]) assert.equal(formatUptime(value), '—')
})

test('资源指标不伪造CPU或MEM，工作集比值保留真实统计口径', () => {
  const snapshot = { memoryBytes: 512 * 1024 ** 2, totalMemoryBytes: 8 * 1024 ** 3 } as RuntimeSnapshot
  assert.equal(formatPercent(memoryPercent(snapshot)), '6.3%')
  assert.equal(formatPercent(0), '0%')
  assert.equal(formatBytes(snapshot.memoryBytes), '512.0 MB')
  assert.equal(memoryPercent({ ...snapshot, totalMemoryBytes: 0 }), null)
  assert.equal(memoryPercent({ ...snapshot, memoryBytes: null }), null)
  assert.equal(formatPercent(memoryPercent({ ...snapshot, memoryBytes: 2, totalMemoryBytes: 1 })), '200%')
  for (const value of [null, undefined, NaN, Infinity, -1]) assert.equal(formatPercent(value), '—')
})

test('完成提示不回放历史、不消费未读；同批真实结束事件可汇总', () => {
  const item = (id: string, event: string): WorkNotification => ({ id, event, kind: 'mission', entityId: id, sceneId: 'daily', title: id, detail: '', level: 'info', createdAt: '', read: false })
  const initial = completionUpdates(undefined, [item('old', 'ended')])
  assert.equal(initial.additions.length, 0)
  const batch = [item('verified', 'verified'), item('done', 'done'), item('busy', 'running'), item('old', 'ended')]
  const next = completionUpdates(initial.known, batch)
  assert.deepEqual(next.additions.map(value => value.id), ['verified', 'done'])
  assert.equal(next.additions[0].read, false)
  assert.equal(completionUpdates(next.known, batch.map(value => ({ ...value, read: true }))).additions.length, 0)
})
