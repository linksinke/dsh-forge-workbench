import assert from 'node:assert/strict'
import test from 'node:test'
import { createCloseCoordinator } from '../src/lib/close-coordinator.ts'

test('退出等待未完成保存；重复点击只提交一次关闭', async () => {
  let complete!: (saved: boolean) => void
  let writes = 0, exits = 0
  const barrier = new Promise<boolean>(resolve => { complete = resolve })
  const coordinator = createCloseCoordinator(() => { writes++; return barrier })
  const first = coordinator.run(async () => { exits++ })
  const repeated = coordinator.run(async () => { exits += 100 })
  assert.equal(first, repeated)
  await Promise.resolve()
  assert.equal(writes, 1)
  assert.equal(exits, 0)
  complete(true)
  assert.equal(await first, true)
  assert.equal(exits, 1)
})

test('保存失败保留窗口；修复保存后允许重试', async () => {
  let saved = false, exits = 0
  const coordinator = createCloseCoordinator(async () => saved)
  assert.equal(await coordinator.run(async () => { exits++ }), false)
  assert.equal(exits, 0)
  saved = true
  assert.equal(await coordinator.run(async () => { exits++ }), true)
  assert.equal(exits, 1)
})

test('记住关闭方式必须先进入保存快照再退出', async () => {
  const order: string[] = []
  let remembered = false
  const coordinator = createCloseCoordinator(async () => {
    assert.equal(remembered, true)
    order.push('save')
    return true
  })
  await coordinator.run(async () => { order.push('quit') }, () => { remembered = true; order.push('remember') })
  assert.deepEqual(order, ['remember', 'save', 'quit'])
})

test('保存抛错不退出，锁会释放；原生退出抛错也可重试', async () => {
  let attempts = 0, exits = 0
  const coordinator = createCloseCoordinator(async () => {
    if (++attempts === 1) throw new Error('synthetic save failure')
    return true
  })
  await assert.rejects(coordinator.run(async () => { exits++ }), /synthetic save failure/)
  assert.equal(exits, 0)
  await assert.rejects(coordinator.run(async () => { throw new Error('synthetic native failure') }), /synthetic native failure/)
  assert.equal(await coordinator.run(async () => { exits++ }), true)
  assert.equal(exits, 1)
})

test('设置更新失败时不尝试保存或退出', async () => {
  let saved = false, exited = false
  const coordinator = createCloseCoordinator(async () => { saved = true; return true })
  await assert.rejects(coordinator.run(async () => { exited = true }, () => { throw new Error('prepare failed') }))
  assert.equal(saved, false)
  assert.equal(exited, false)
})
