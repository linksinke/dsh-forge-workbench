import assert from 'node:assert/strict'
import test from 'node:test'
import { hasWorkspaceChange } from '../src/lib/workspace-change.ts'
import { initialData } from '../src/model/index.ts'

test('原对象与仅复制根对象不产生额外快照', () => {
  const state = Object.freeze(initialData('portable-test'))
  assert.equal(hasWorkspaceChange(state, state), false)
  assert.equal(hasWorkspaceChange(state, { ...state }), false)
})

test('业务编辑、主题、关闭方式和新增字段均保留为有效更新', () => {
  const state = initialData('portable-test')
  assert.equal(hasWorkspaceChange(state, { ...state, theme: state.theme === 'dark' ? 'light' : 'dark' }), true)
  assert.equal(hasWorkspaceChange(state, { ...state, closeBehavior: 'quit' }), true)
  assert.equal(hasWorkspaceChange(state, { ...state, documents: [...state.documents, { id: 'new', title: 'keep me', body: 'content', sceneId: state.sceneId, updatedAt: 'test' }] }), true)
  assert.equal(hasWorkspaceChange<object>(state, { ...state, futureField: 1 }), true)
})

test('相同键数量但删除/替换字段不能误判为无变化', () => {
  assert.equal(hasWorkspaceChange<object>({ a: undefined }, { b: undefined }), true)
  const previous = { a: { id: 1 } }
  assert.equal(hasWorkspaceChange(previous, { a: { id: 1 } }), true)
})
