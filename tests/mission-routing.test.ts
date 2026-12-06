import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData } from '../src/model/index.ts'
import { routeMission } from '../src/features/mission/mission-routing.ts'
import { TEST_PATHS, v1Path } from './fixtures/paths.ts'

const data = initialData(TEST_PATHS.root)

test('视频学习目标自动绑定学习场景的工作目录', () => {
  const route = routeMission(
    data,
    'https://www.bilibili.com/video/BV1ys19zRETg/ 总结为报告',
    'auto'
  )
  assert.equal(route.mode, 'learning')
  assert.equal(route.scene.id, 'learning')
  assert.equal(route.scene.directory, v1Path.scene('learning', TEST_PATHS.root))
})

test('修复目标优先于其中的文档关键词', () => {
  const route = routeMission(data, '修复编译失败，保存验证报告', 'auto')
  assert.equal(route.mode, 'debug')
  assert.equal(route.scene.id, 'development')
})

test('明确选择的工作方式保持有效，未配置的默认场景回退当前场景', () => {
  assert.equal(routeMission(data, '研究视频问题', 'creation').mode, 'creation')
  const custom = {
    ...data,
    sceneId: 'custom',
    scenes: [
      {
        id: 'custom',
        title: '自定义',
        description: '',
        directory: TEST_PATHS.projectRoot,
        color: '#fff'
      }
    ]
  }
  assert.equal(
    routeMission(custom, '学习课程', 'auto').scene.directory,
    TEST_PATHS.projectRoot
  )
})

test('普通目标沿用当前场景，路由过程不修改数据', () => {
  const before = JSON.stringify(data)
  const route = routeMission(data, '继续今天的工作', 'auto')
  assert.equal(route.scene.id, data.sceneId)
  assert.equal(route.mode, 'auto')
  assert.equal(JSON.stringify(data), before)
})
