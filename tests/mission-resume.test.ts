import assert from 'node:assert/strict'
import test from 'node:test'
import { resumeMission, missionContent } from '../src/features/mission/mission-resume.ts'
import type { Mission } from '../src/model/index.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const mission: Mission = { id: 'm', requestId: 'old', sessionId: 's', title: '目标', goal: '完成报告', sceneId: 'daily', directory: TEST_PATHS.root, mode: 'auto', status: 'error', createdAt: '', updatedAt: '', lastError: 'timeout' }

test('失败续接先建立新请求并保留历史，再使用官方空内容续接', () => {
  const resumed = resumeMission(mission, 12, 'new', 'today')
  assert.equal(resumed.requestId, 'new')
  assert.equal(resumed.sessionId, mission.sessionId)
  assert.equal(resumed.attempts?.[0].requestId, 'old')
  assert.equal(resumed.attempts?.[0].lastError, 'timeout')
  assert.deepEqual(missionContent(resumed), [])
  assert.throws(() => resumeMission(mission, null, 'new', ''), /未提供可续接/)
})

test('用户停止后的继续保留原目标，普通恢复保持原请求', () => {
  const stopped = resumeMission({ ...mission, status: 'cancelled' }, null, 'next', '')
  assert.ok(missionContent(stopped)[0].text.includes(mission.goal))
  const pending = { ...mission, status: 'recovering' as const }
  assert.equal(resumeMission(pending, null, 'unused', ''), pending)
})
