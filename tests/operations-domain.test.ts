import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData, type Customer, type Delivery, type PaymentTransaction } from '../src/model/index.ts'
import { allocatePayment, customerAttention, deliveryCollected, parseMoney, paymentAllocated, quadrantEffort, reconcilePayment, updateDeliveryPriority } from '../src/features/operations/operations-domain.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

const customer: Customer = { id: 'customer', name: '测试客户', source: '介绍', stage: 'active', tier: 'normal', note: '', createdAt: '', updatedAt: '' }
const delivery: Delivery = { id: 'delivery', customerId: customer.id, title: '交付方案', kind: 'paid', month: '2026-12', status: 'doing', dueAt: '2026-12-01', expectedAmountMinor: 120000, acceptance: '', quadrant: 'unassessed', priorityReason: '', effortPoints: 0, owner: '', blocked: false, priorityUpdatedAt: '', priorityHistory: [], createdAt: '', updatedAt: '' }
const payment: PaymentTransaction = { id: 'payment', customerId: customer.id, channel: 'wechat', amountMinor: 100000, currency: 'CNY', status: 'unmatched', memo: '阶段款', paidAt: '2026-12-02', createdAt: '' }

test('金额输入只接受两位小数以内的正数', () => {
  assert.equal(parseMoney('1,200.50'), 120050)
  assert.equal(parseMoney('20'), 2000)
  for (const value of ['', '0', '-1', '1.234', 'abc']) assert.equal(parseMoney(value), undefined)
})

test('流水支持分次核销并保持金额守恒', () => {
  const operations = { ...initialData(TEST_PATHS.root).operations, customers: [customer], deliveries: [delivery], payments: [payment] }
  const partial = allocatePayment(operations, payment.id, delivery.id, 40000, 'a1', 'now')
  assert.equal(partial.payments[0].status, 'partial')
  assert.equal(paymentAllocated(partial, payment.id), 40000)
  assert.equal(deliveryCollected(partial, delivery.id), 40000)
  assert.throws(() => reconcilePayment(partial, payment.id), /完整核销/)
  assert.throws(() => allocatePayment(partial, payment.id, delivery.id, 70000, 'a2', 'now'), /超过/)
  const matched = allocatePayment(partial, payment.id, delivery.id, 60000, 'a2', 'now')
  assert.equal(matched.payments[0].status, 'matched')
  assert.equal(reconcilePayment(matched, payment.id).payments[0].status, 'reconciled')
})

test('待回复、逾期交付和待核对资金共同提升客户关注度', () => {
  const data = initialData(TEST_PATHS.root).operations
  data.customers = [customer]
  data.deliveries = [delivery]
  data.payments = [payment]
  data.messages = [{ id: 'message', channel: 'wechat', customerId: customer.id, sender: '客户', summary: '询问进度', intent: '进度询问', risk: 'L2', state: 'pending', draft: '', isGroup: false, receivedAt: '' }]
  const attention = customerAttention(data, customer, new Date('2026-12-03T12:00:00').getTime())
  assert.equal(attention.level, 'focus')
  assert.ok(attention.reasons.some(item => item.includes('待处理')))
  assert.ok(attention.reasons.some(item => item.includes('逾期')))
  assert.ok(attention.reasons.some(item => item.includes('待核对')))
})

test('四象限按计划精力计算占比并记录迁移依据', () => {
  const data = initialData(TEST_PATHS.root).operations
  data.deliveries = [delivery]
  const planned = updateDeliveryPriority(data, delivery.id, { quadrant: 'plan', priorityReason: '长期价值', effortPoints: 60, owner: '本人', blocked: false }, '2026-12-02T10:00:00Z')
  const fired = updateDeliveryPriority(planned, delivery.id, { quadrant: 'fire', priorityReason: '交付窗口临近', effortPoints: 25, owner: '本人', blocked: true }, '2026-12-02T11:00:00Z')
  assert.equal(fired.deliveries[0].priorityHistory.length, 2)
  assert.deepEqual(fired.deliveries[0].priorityHistory[0], { from: 'plan', to: 'fire', reason: '交付窗口临近', changedAt: '2026-12-02T11:00:00Z' })
  assert.equal(quadrantEffort(fired.deliveries).fire.percent, 100)
  assert.equal(quadrantEffort([...fired.deliveries, { ...delivery, id: 'delegated', quadrant: 'delegate', effortPoints: 75 }]).fire.percent, 25)
  assert.throws(() => updateDeliveryPriority(data, delivery.id, { quadrant: 'plan', priorityReason: '', effortPoints: -1, owner: '', blocked: false }, 'now'), /非负整数/)
})
