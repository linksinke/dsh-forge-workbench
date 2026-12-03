import type {
  Customer,
  Delivery,
  DeliveryQuadrant,
  OperationsData,
  PaymentAllocation,
  PaymentTransaction,
} from '../../model/index.ts'

export const quadrantTargets: Record<Exclude<DeliveryQuadrant, 'unassessed'>, number> = {
  plan: 60,
  fire: 25,
  delegate: 15,
  drop: 0,
}

export interface QuadrantEffort {
  points: number
  percent: number
  target: number
}

export function quadrantEffort(deliveries: Delivery[]): Record<Exclude<DeliveryQuadrant, 'unassessed'>, QuadrantEffort> {
  const total = deliveries.reduce((sum, item) => sum + item.effortPoints, 0)
  return Object.fromEntries(Object.entries(quadrantTargets).map(([quadrant, target]) => {
    const points = deliveries.filter(item => item.quadrant === quadrant).reduce((sum, item) => sum + item.effortPoints, 0)
    return [quadrant, { points, target, percent: total ? Math.round(points / total * 100) : 0 }]
  })) as Record<Exclude<DeliveryQuadrant, 'unassessed'>, QuadrantEffort>
}

export function updateDeliveryPriority(
  data: OperationsData,
  deliveryId: string,
  change: Pick<Delivery, 'quadrant' | 'priorityReason' | 'effortPoints' | 'owner' | 'blocked'>,
  changedAt: string,
): OperationsData {
  if (!Number.isSafeInteger(change.effortPoints) || change.effortPoints < 0) throw new Error('计划精力必须是非负整数')
  const delivery = data.deliveries.find(item => item.id === deliveryId)
  if (!delivery) throw new Error('交付记录不存在')
  const priorityHistory = delivery.quadrant === change.quadrant
    ? delivery.priorityHistory
    : [{ from: delivery.quadrant, to: change.quadrant, reason: change.priorityReason.trim(), changedAt }, ...delivery.priorityHistory]
  return {
    ...data,
    deliveries: data.deliveries.map(item => item.id === deliveryId ? {
      ...item,
      ...change,
      priorityReason: change.priorityReason.trim(),
      owner: change.owner.trim(),
      priorityUpdatedAt: changedAt,
      priorityHistory,
      updatedAt: changedAt,
    } : item),
  }
}

export interface CustomerAttention {
  score: number
  level: 'normal' | 'attention' | 'focus'
  reasons: string[]
}

export function monthKey(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

export function formatMoney(amountMinor: number): string {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
  }).format(amountMinor / 100)
}

export function parseMoney(value: string): number | undefined {
  const normalized = value.trim().replace(/,/g, '')
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return undefined
  const [whole, decimal = ''] = normalized.split('.')
  const amount = Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
  return Number.isSafeInteger(amount) && amount > 0 ? amount : undefined
}

export function paymentAllocated(data: OperationsData, transactionId: string): number {
  return data.allocations
    .filter(item => item.transactionId === transactionId)
    .reduce((sum, item) => sum + item.amountMinor, 0)
}

export function deliveryCollected(data: OperationsData, deliveryId: string): number {
  return data.allocations
    .filter(item => item.deliveryId === deliveryId)
    .reduce((sum, item) => sum + item.amountMinor, 0)
}

export function customerAttention(
  data: OperationsData,
  customer: Customer,
  referenceTime = Date.now(),
): CustomerAttention {
  let score = customer.tier === 'important' ? 30 : customer.tier === 'watch' ? 20 : 0
  const reasons: string[] = []
  if (customer.tier === 'important') reasons.push('人工标记为重要')
  if (customer.tier === 'watch') reasons.push('人工标记为观察')

  const pendingMessages = data.messages.filter(item => item.customerId === customer.id && ['pending', 'drafted'].includes(item.state)).length
  if (pendingMessages) {
    score += Math.min(30, pendingMessages * 10)
    reasons.push(`${pendingMessages} 条消息待处理`)
  }

  const activeDeliveries = data.deliveries.filter(item => item.customerId === customer.id && !['settled', 'complete', 'cancelled'].includes(item.status))
  const overdue = activeDeliveries.filter(item => item.dueAt && new Date(`${item.dueAt}T23:59:59`).getTime() < referenceTime).length
  if (activeDeliveries.length) {
    score += Math.min(20, activeDeliveries.length * 5)
    reasons.push(`${activeDeliveries.length} 项交付进行中`)
  }
  if (overdue) {
    score += Math.min(30, overdue * 15)
    reasons.push(`${overdue} 项交付已逾期`)
  }

  const unmatched = data.payments.filter(item => item.customerId === customer.id && ['pending', 'unmatched', 'partial'].includes(item.status)).length
  if (unmatched) {
    score += Math.min(20, unmatched * 10)
    reasons.push(`${unmatched} 笔资金待核对`)
  }

  const capped = Math.min(100, score)
  return {
    score: capped,
    level: capped >= 40 ? 'focus' : capped >= 20 ? 'attention' : 'normal',
    reasons: reasons.length ? reasons : ['当前没有异常信号'],
  }
}

export function allocatePayment(
  data: OperationsData,
  transactionId: string,
  deliveryId: string,
  amountMinor: number,
  id: string,
  createdAt: string,
): OperationsData {
  const transaction = data.payments.find(item => item.id === transactionId)
  const delivery = data.deliveries.find(item => item.id === deliveryId)
  if (!transaction) throw new Error('资金流水不存在')
  if (!delivery) throw new Error('交付记录不存在')
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error('核销金额必须大于零')
  const allocated = paymentAllocated(data, transactionId)
  if (allocated + amountMinor > transaction.amountMinor) throw new Error('核销金额超过流水剩余金额')
  const allocation: PaymentAllocation = { id, transactionId, deliveryId, amountMinor, createdAt }
  const nextAllocated = allocated + amountMinor
  const status: PaymentTransaction['status'] = nextAllocated === transaction.amountMinor ? 'matched' : 'partial'
  return {
    ...data,
    allocations: [allocation, ...data.allocations],
    payments: data.payments.map(item => item.id === transactionId ? { ...item, status } : item),
  }
}

export function reconcilePayment(data: OperationsData, transactionId: string): OperationsData {
  const transaction = data.payments.find(item => item.id === transactionId)
  if (!transaction) throw new Error('资金流水不存在')
  if (paymentAllocated(data, transactionId) !== transaction.amountMinor) throw new Error('流水尚未完整核销')
  return {
    ...data,
    payments: data.payments.map(item => item.id === transactionId ? { ...item, status: 'reconciled' } : item),
  }
}
