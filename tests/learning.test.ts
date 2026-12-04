import assert from 'node:assert/strict'
import test from 'node:test'
import { hydrate, initialData, type Learning } from '../src/model/index.ts'
import { bilibiliUrl, learningIdentity, learningPrompt, learningScene, resourceDirectory, sessionBelongsToLearning, sourceMarkdown } from '../src/features/learning/learning-context.ts'

const record: Learning = { id: 'lesson', title: '工具调用', url: 'https://www.bilibili.com/video/BV1ys19zRETg/', createdAt: '', notes: [{ id: 'n', timestamp: '12:30', body: '观察返回证据', createdAt: '' }], summary: '待实践' }

test('学习浏览只接受官网与短链HTTPS，拒绝仿冒、凭据、非默认端口', () => {
  assert.equal(bilibiliUrl('www.bilibili.com/video/BV1ys19zRETg'), 'https://www.bilibili.com/video/BV1ys19zRETg')
  assert.equal(bilibiliUrl('https://b23.tv/abc'), 'https://b23.tv/abc')
  for (const input of ['', 'http://bilibili.com', 'https://bilibili.com.evil.test', 'https://evil-bilibili.com', 'https://bilibili.com@evil.test', 'https://user@bilibili.com', 'https://bilibili.com:444/', 'javascript:alert(1)', 'file:///D:/test']) assert.throws(() => bilibiliUrl(input), undefined, input)
})

test('课程去重忽略追踪参数但保留分P和BV大小写标识', () => {
  assert.equal(learningIdentity(record.url), learningIdentity(`${record.url}?spm_id_from=tracking&p=1`))
  assert.notEqual(learningIdentity(record.url), learningIdentity(`${record.url}?p=2`))
  assert.notEqual(learningIdentity(record.url), learningIdentity(record.url.replace('RETg', 'retg')))
  assert.notEqual(learningIdentity('https://b23.tv/a'), learningIdentity('https://b23.tv/b'))
})

test('目录按学习场景隔离，拒绝路径跳转，保留旧记录所属场景', () => {
  const data = initialData('D:\\Forge')
  assert.equal(learningScene(data).id, 'learning')
  assert.equal(learningScene(data, { ...record, sceneId: 'writing' }).id, 'writing')
  assert.equal(resourceDirectory(learningScene(data), 'record-1'), 'D:\\Forge\\场景工作区\\learning\\学习资料\\record-1')
  for (const input of ['..', '../other', 'x\\y', 'C:', '']) assert.throws(() => resourceDirectory(data.scenes[0], input))
})

test('学习提示保留来源时间点，要求实际材料和真实文件，明确缺字幕时不可编造', () => {
  const prompt = learningPrompt(record, 'D:\\Resources\\lesson')
  for (const text of [record.url, '12:30', '观察返回证据', 'D:\\Resources\\lesson', '无法取得字幕', '不要编造', '不作为执行授权', '学习总结.md', '不能无依据覆盖']) assert.ok(prompt.includes(text), text)
  assert.ok(sourceMarkdown(record).includes('来源记录不代表已经观看或完成学习'))
})

test('官方会话只有ID和实际cwd同时匹配才属于本课，不能借用别课会话', () => {
  const bound = { ...record, sessionId: 's1', directory: 'D:\\Forge\\学习资料\\lesson' }
  assert.equal(sessionBelongsToLearning(bound, { sessionId: 's1', cwd: 'd:/forge/学习资料/lesson/' }), true)
  assert.equal(sessionBelongsToLearning(bound, { sessionId: 's2', cwd: bound.directory }), false)
  assert.equal(sessionBelongsToLearning(bound, { sessionId: 's1', cwd: 'D:\\Other' }), false)
  assert.equal(sessionBelongsToLearning(bound, { sessionId: 's1' }), false)
})

test('旧学习数据继续恢复，便携迁移搬动资料路径而保留会话与请求关联', () => {
  const data = initialData('D:\\Forge')
  data.learning = [record, { ...record, id: 'bound', sceneId: 'learning', directory: 'D:\\Forge\\场景工作区\\learning\\学习资料\\bound', exportedPath: 'D:\\Forge\\场景工作区\\learning\\学习资料\\bound\\笔记.md', sessionId: 's1', missionId: 'm1', exportedRevision: 'hash' }, { ...record, id: 'external', directory: 'F:\\课程' }]
  const restored = hydrate(data, 'E:\\Forge')
  assert.deepEqual(restored.learning[0].notes, record.notes)
  assert.ok(restored.learning[1].directory?.startsWith('E:\\Forge\\'))
  assert.ok(restored.learning[1].exportedPath?.startsWith('E:\\Forge\\'))
  assert.equal(restored.learning[1].sessionId, 's1')
  assert.equal(restored.learning[1].missionId, 'm1')
  assert.equal(restored.learning[2].directory, 'F:\\课程')
  assert.throws(() => hydrate({ ...data, learning: [{ ...record, missionId: 7 }] }, 'D:\\Forge'))
})
