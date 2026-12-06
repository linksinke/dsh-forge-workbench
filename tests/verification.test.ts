import assert from 'node:assert/strict'
import test from 'node:test'
import { artifactPlan, summarizeChecks } from '../src/features/mission/verification.ts'
import { missionHistory } from '../src/features/mission/mission-history.ts'
import { missionOutcome } from '../src/features/mission/missions.ts'
import type { Mission } from '../src/model/index.ts'
import { eventRecord } from './fixtures/events.ts'
import { TEST_FILES, TEST_PATHS, v1Path } from './fixtures/paths.ts'

const mission: Mission = { id: 'm', requestId: 'req', sessionId: 's', title: '', goal: '', sceneId: 'daily', directory: v1Path.scene('daily', TEST_PATHS.root), mode: 'auto', status: 'verify', createdAt: '', updatedAt: '' }
const record = (seq: number, type: string, data: Record<string, unknown>) => eventRecord(type, seq, data, 0)
const history = [record(1, 'turn/start', { turn: 1 }), record(2, 'user/message', { source: { rpcId: 'req' } }), record(3, 'tool/call', { name: 'write', callId: 'c', arguments: JSON.stringify({ file_path: TEST_FILES.report, content: '正文' }) }), record(4, 'tool/result', { message: { toolCallId: 'c' } }), record(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } })]

test('文件核验关联本次请求和成功工具结果，保留最后一次write内容', () => {
  const more = [record(5, 'tool/call', { name: 'write', callId: 'c2', arguments: JSON.stringify({ file_path: TEST_FILES.report, content: '修订' }) }), record(6, 'tool/result', { message: { toolCallId: 'c2' } }), record(7, 'turn/end', { turn: 1 })]
  const plan = artifactPlan(mission, [...history.slice(0, 4), ...more], true)
  assert.deepEqual(plan.candidates, [{ path: TEST_FILES.report, content: '修订', callSeq: 5 }])
  assert.equal(plan.sourceEndSeq, 7)
  assert.equal(artifactPlan({ ...mission, requestId: 'other' }, history, true).candidates.length, 0)
  assert.equal(artifactPlan(mission, history, false).candidates.length, 0)
})

test('空文件集不会通过，失败结果和其他文件变更保留未知', () => {
  const failed = history.map(item => item.event.type === 'tool/result' ? record(4, 'tool/result', { message: { toolCallId: 'c', isError: true } }) : item)
  assert.equal(summarizeChecks([], artifactPlan(mission, failed, true)).status, 'unknown')
  assert.equal(summarizeChecks([], { candidates: [] }).status, 'skipped')
  assert.equal(summarizeChecks([{ path: '报告.md', status: 'fail', message: '' }], { candidates: [] }).status, 'fail')
  assert.equal(summarizeChecks([{ path: '报告.md', status: 'pass', message: '' }], { candidates: [], reason: '其他工具修改待查' }).status, 'unknown')
})

test('恢复向前分页并固定日志切点，窗口未覆盖时不补发输入', async () => {
  const reads: Record<string, unknown>[] = []
  const result = await missionHistory(async (_method, args) => {
    reads.push(args)
    return reads.length === 1 ? { records: history.slice(2), hasMore: true, cursor: 5 } : { records: history.slice(0, 2), hasMore: false, cursor: 5 }
  }, mission)
  assert.equal(result.records.length, 5)
  assert.equal(result.complete, true)
  assert.deepEqual(reads[1].request, { address: { kind: 'session', sessionId: 's' }, maxMessages: 100, beforeSeq: 3, throughSeq: 5 })
  const outcome = missionOutcome(mission, [], { running: false, pendingInput: [], queue: null }, false)
  assert.equal(outcome.status, 'recovering')
  assert.equal(outcome.retry, undefined)
})
