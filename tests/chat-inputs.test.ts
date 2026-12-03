import assert from 'node:assert/strict'
import test from 'node:test'
import { chatInputs, confirmedRequests, outgoingInput } from '../src/features/chat/chat-inputs.ts'

test('不同会话保留各自草稿，异步发送成功只清理原会话原输入', () => {
  let state = chatInputs({}, { type: 'edit', sessionId: 'a', text: 'A草稿' })
  state = chatInputs(state, { type: 'edit', sessionId: 'b', text: 'B草稿' })
  state = chatInputs(state, { type: 'accepted', sessionId: 'a', text: 'A草稿' })
  assert.equal(state.a.text, '')
  assert.equal(state.b.text, 'B草稿')
  state = chatInputs(state, { type: 'edit', sessionId: 'a', text: '发送后新输入' })
  assert.equal(chatInputs(state, { type: 'accepted', sessionId: 'a', text: 'A草稿' }).a.text, '发送后新输入')
})

test('待确认请求按会话和requestId核对，重试标识在切换时保留', () => {
  let state = chatInputs({}, { type: 'submit', sessionId: 'a', pending: { id: 'request-a', text: '待确认' } })
  state = chatInputs(state, { type: 'submit', sessionId: 'b', pending: { id: 'request-b', text: '另一个' } })
  assert.equal(chatInputs(state, { type: 'confirmed', sessionId: 'a', requestId: 'request-b' }), state)
  state = chatInputs(state, { type: 'confirmed', sessionId: 'a', requestId: 'request-a' })
  assert.equal(state.a.pending, undefined)
  assert.equal(state.b.pending?.id, 'request-b')
})

test('重连快照及实时事件仅承认带官方user来源的同一输入标识', () => {
  const event = (kind: string, rpcId: string) => ({ type: 'user/message', data: { source: { kind, rpcId } } })
  assert.deepEqual(confirmedRequests({ type: 'snapshot', records: [{ event: event('user', 'accepted') }, { event: event('skill-catalog', 'ignored') }] }), ['accepted'])
  assert.deepEqual(confirmedRequests({ type: 'event', event: event('user', 'live') }), ['live'])
  assert.deepEqual(confirmedRequests(null), [])
})

test('有意再次发送已受理的同文消息使用新ID，未确认重试跨重载仍用原ID', () => {
  const pending = { id: 'old', text: '继续' }
  const messages = [{ sessionId: 's', requestId: 'old', text: '继续', phase: 'accepted' }]
  assert.equal(outgoingInput('s', '继续', messages, pending, () => 'new').id, 'new')
  assert.equal(outgoingInput('s', '继续', [{ ...messages[0], phase: 'uncertain' }], undefined, () => 'new').id, 'old')
  assert.equal(outgoingInput('other', '继续', messages, undefined, () => 'new').id, 'new')
})
