import assert from 'node:assert/strict'
import test from 'node:test'
import { applyFrame, emptyConversation, eventMessage, type WireEvent } from '../src/features/chat/conversation.ts'

const event = (type: string, data: Record<string, unknown>, seq = 1): WireEvent => ({ type, data, seq, time: 1 })
test('人类对话投影筛掉运行上下文与工具材料，保留用户原话', () => {
  for (const kind of ['runtime-context', 'skill-catalog', 'time-context']) {
    assert.equal(eventMessage(event('user/message', { id: kind, source: { kind }, content: [{ type: 'text', text: '内部上下文' }] })), null)
  }
  assert.equal(eventMessage(event('user/message', { id: 'user', source: { kind: 'user', rpcId: 'request-1' }, content: [{ type: 'text', text: '帮我总结' }] }))?.text, '帮我总结')
})

test('上下文替换不覆盖人的原始聊天投影', () => {
  assert.equal(eventMessage({ ...event('user/message', { content: [{ type: 'text', text: '压缩材料' }], source: { kind: 'user' } }), surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } }), null)
})

test('工具结果读取官方 message 包装中的正文', () => {
  const message = eventMessage(event('tool/result', { message: { id: 'tool-result', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'call', content: [{ type: 'text', text: '验证成功' }] }] } }))
  assert.equal(message?.role, 'tool')
  assert.equal(message?.text, '验证成功')
})

test('回合失败显示官方 reason.error 中的模型错误', () => {
  const message = eventMessage(event('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'AUTH_ERROR', message: '模型凭据无效' } } }))
  assert.equal(message?.role, 'error')
  assert.ok(message?.text.includes('模型凭据无效'))
  assert.equal(eventMessage(event('turn/end', { turn: 2, reason: { kind: 'completed' } })), null)
})

test('快照恢复持久历史与活动输出并去重旧事件', () => {
  const durable = event('user/message', { content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }, 7)
  const snapshot = applyFrame(emptyConversation(), { type: 'snapshot', cursor: 7, records: [{ type: 'event', event: durable }], assistantStream: { revision: 4, activeAttempt: { attemptId: 'a', startedAfterSeq: 7, turn: 1, step: 0, nextIndex: 4, stream: [{ type: 'text-chunks', time0: 10, index: 0, dt: [1], texts: ['已有', '输出'] }, { type: 'reasoning-chunks', time0: 12, index: 1, dt: [], texts: ['内部推理'] }, { type: 'chunk', time: 13, chunk: { type: 'text-delta', index: 2, text: '。' } }] } } })
  assert.equal(snapshot.live, '已有输出。')
  assert.equal(snapshot.nextIndex, 4)
  assert.equal(applyFrame(snapshot, { type: 'event', event: durable }).events.length, 1)
  assert.equal(applyFrame(snapshot, { type: 'event', event: event('turn/end', {}, 8) }).cursor, 8)
})

test('临时输出按 attempt 和 index 去重，缺口要求恢复快照', () => {
  let state = applyFrame(emptyConversation(), { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a' } })
  const chunk = { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a', index: 0, chunk: { type: 'text-delta', text: '你好' } } }
  state = applyFrame(state, chunk)
  assert.equal(applyFrame(state, chunk).live, '你好')
  assert.equal(applyFrame(state, { type: 'assistant-stream', frame: { ...chunk.frame, attemptId: 'old', index: 1 } }).live, '你好')
  assert.match(applyFrame(state, { type: 'assistant-stream', frame: { ...chunk.frame, index: 3 } }).error || '', /缺口/)
  assert.equal(applyFrame(state, { type: 'assistant-stream', frame: { type: 'end', attemptId: 'a', revision: 3, index: 1, outcome: { kind: 'abandoned' } } }).live, '')
})
