import test from 'node:test'
import assert from 'node:assert/strict'
import { ownedSession } from '../src/features/chat/engine-ui-ownership.ts'

test('工作台只接受当前可见宿主所属的会话选择，旧主机与广播不能串会话', () => {
  const event = { owner: 'host-a', scope: 'documents', sessionId: 'document-session' }
  assert.equal(ownedSession(event, 'host-a', 'documents', true), 'document-session')
  assert.equal(ownedSession(event, 'host-b', 'documents', true), undefined)
  assert.equal(ownedSession(event, 'host-a', 'brain', true), undefined)
  assert.equal(ownedSession(event, 'host-a', 'documents', false), undefined)
  for (const value of ['legacy-session', null, {}, { ...event, sessionId: '' }, { ...event, sessionId: 'a\nb' }, { ...event, sessionId: 'x'.repeat(257) }]) {
    assert.equal(ownedSession(value, 'host-a', 'documents', true), undefined)
  }
})
