import assert from 'node:assert/strict'
import test from 'node:test'
import { missionOutcome, missionPrompt } from '../src/features/mission/missions.ts'
import type { Mission } from '../src/model/index.ts'
import { eventRecord } from './fixtures/events.ts'
import { TEST_PATHS, v1Path } from './fixtures/paths.ts'

const mission: Mission = { id: 'goal', requestId: 'request-2', sessionId: 'session', title: '保存报告', goal: '整理资料并保存报告', sceneId: 'daily', directory: v1Path.scene('daily', TEST_PATHS.root), mode: 'debug', status: 'recovering', createdAt: '', updatedAt: '' }
const idle = { running: false, pendingInput: [] as string[], queue: null }
const record = (type: string, seq: number, data: Record<string, unknown>) => eventRecord(type, seq, data, 0)
const entered = [record('turn/start', 4, { turn: 2 }), record('user/message', 5, { source: { kind: 'user', rpcId: mission.requestId }, content: [] })]

test('目标恢复只使用本次请求的执行证据', () => {
  const oldEnd = record('turn/end', 3, { turn: 1, reason: { kind: 'completed' } })
  assert.equal(missionOutcome(mission, [oldEnd], idle).status, 'recovering')
  assert.equal(missionOutcome(mission, [oldEnd], { ...idle, queue: [{ rpcId: mission.requestId }] }).status, 'queued')
  assert.equal(missionOutcome(mission, [...entered, record('turn/end', 6, { turn: 7, reason: { kind: 'completed' } })], idle).status, 'recovering')
})

test('目标结束保留待核验、停止和失败语义', () => {
  assert.equal(missionOutcome(mission, [...entered, record('turn/end', 6, { turn: 2, reason: { kind: 'completed' } })], idle).status, 'verify')
  assert.equal(missionOutcome(mission, [...entered, record('turn/end', 6, { turn: 2, reason: { kind: 'aborted' } })], idle).status, 'cancelled')
  assert.deepEqual(missionOutcome(mission, [...entered, record('turn/end', 6, { turn: 2, reason: { kind: 'error', error: { message: '模型不可用' } } })], idle), { status: 'error', lastError: '模型不可用' })
})

test('目标在对应输入进入后展示执行与交互状态', () => {
  assert.equal(missionOutcome(mission, entered, { ...idle, running: true }).status, 'running')
  assert.equal(missionOutcome(mission, entered, { ...idle, running: true, pendingInput: ['approval'] }).status, 'input')
  assert.equal(missionOutcome(mission, entered, idle).status, 'recovering')
})

test('目标执行材料保留用户目标、工作模式和绑定目录', () => {
  const prompt = missionPrompt(mission)
  for (const value of [mission.goal, mission.directory, '自动调试']) assert.ok(prompt.includes(value))
})
