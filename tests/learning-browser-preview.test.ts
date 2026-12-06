import test from 'node:test'
import assert from 'node:assert/strict'
import { initialPreviewHistory, navigatePreview } from '../src/features/learning/learning-browser-preview.ts'

test('官网预览地址历史允许返回和前进，新导航截断旧前进分支，原状态不变', () => {
  const start = initialPreviewHistory()
  const video = 'https://www.bilibili.com/video/BV1ys19zRETg/'
  const first = navigatePreview(start, { id: '1', action: 'navigate', url: video })
  const back = navigatePreview(first, { id: '2', action: 'back' })
  assert.equal(back.index, 0)
  assert.equal(navigatePreview(back, { id: '3', action: 'forward' }).urls[1], video)
  const changed = navigatePreview(back, { id: '4', action: 'navigate', url: 'https://space.bilibili.com/1' })
  assert.equal(changed.urls.length, 2)
  assert.equal(changed.urls.includes(video), false)
  assert.deepEqual(start, initialPreviewHistory())
})

test('重复布局通知不重载，刷新与同地址导航重新加载，历史边界不越界', () => {
  const first = navigatePreview(initialPreviewHistory(), { id: '1', action: 'reload' })
  assert.equal(first.revision, 1)
  assert.equal(navigatePreview(first, { id: '1', action: 'reload' }), first)
  assert.equal(navigatePreview(first, { id: '2', action: 'navigate', url: first.urls[0] }).revision, 2)
  assert.equal(navigatePreview(first, { id: '3', action: 'back' }).index, 0)
  assert.equal(navigatePreview(first, { id: '4', action: 'forward' }).index, 0)
})

test('预览不能因缺少原生宿主而放松官网地址限制', () => {
  for (const url of ['https://bilibili.com.evil.test/', 'javascript:alert(1)', 'http://www.bilibili.com/', 'https://user@www.bilibili.com/']) {
    assert.throws(() => navigatePreview(initialPreviewHistory(), { id: 'x', action: 'navigate', url }))
  }
})
