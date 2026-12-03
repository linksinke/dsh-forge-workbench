import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BriefcaseBusiness,
  CheckCircle2,
  CircleDollarSign,
  Columns3,
  Clock3,
  Flame,
  Forward,
  LayoutGrid,
  Link2,
  MessageSquareText,
  Pencil,
  Search,
  ShieldCheck,
  Users,
  WalletCards,
} from 'lucide-react'
import { AddButton, Button, Empty, Field, Modal, dateLabel } from '@/components/ui'
import {
  now,
  uid,
  type AppData,
  type Customer,
  type CustomerStage,
  type CustomerTier,
  type Delivery,
  type DeliveryKind,
  type DeliveryQuadrant,
  type DeliveryStatus,
  type ManagedMessage,
  type MessageChannel,
  type MessageRisk,
  type PaymentChannel,
  type PaymentTransaction,
} from '@/model'
import {
  allocatePayment,
  customerAttention,
  deliveryCollected,
  formatMoney,
  monthKey,
  parseMoney,
  paymentAllocated,
  quadrantEffort,
  reconcilePayment,
  updateDeliveryPriority,
} from './operations-domain'
import './operations.css'
import { WechatWatch, WechatWatchStatus, useMessageWatchPolicies } from './WechatWatch'
import { MessageIntelligence } from './MessageIntelligence'
import { isChannelIsolated } from './wechat-watch-model'

type OperationsTab = 'deliveries' | 'customers' | 'messages' | 'payments'
type DeliveryView = 'board' | 'matrix'
type ModalKind = 'customer' | 'delivery' | 'priority' | 'message' | 'payment' | null

interface Props {
  data: AppData
  update: (change: (data: AppData) => AppData) => void
  report: (message: string) => void
  initialSelected?: string
  onAnalyze?: (prompt: string) => Promise<void>
  analysisAvailable?: boolean
}

const tabs: { id: OperationsTab; label: string; icon: typeof BriefcaseBusiness }[] = [
  { id: 'deliveries', label: '交付链', icon: BriefcaseBusiness },
  { id: 'customers', label: '客户链', icon: Users },
  { id: 'messages', label: '消息托管', icon: MessageSquareText },
  { id: 'payments', label: '对账', icon: WalletCards },
]

const customerStages: Record<CustomerStage, string> = {
  lead: '潜在线索',
  contacted: '已接触',
  confirming: '需求确认',
  active: '合作中',
  repeat: '复购',
  paused: '暂缓',
  lost: '流失',
}

const customerTiers: Record<CustomerTier, string> = {
  normal: '普通',
  important: '重要',
  watch: '观察',
}

const deliveryStatuses: Record<DeliveryStatus, string> = {
  clarify: '待澄清',
  confirmed: '已确认',
  doing: '进行中',
  waiting: '待客户输入',
  review: '待验收',
  delivered: '已交付',
  settled: '已结清',
  complete: '已完成',
  cancelled: '已取消',
}

const messageChannels: Record<MessageChannel, string> = { wechat: '微信', qq: 'QQ / TIM', douyin: '抖音', other: '其他' }
const paymentChannels: Record<PaymentChannel, string> = { wechat: '微信', alipay: '支付宝', bank: '银行卡', cash: '现金', other: '其他' }
const paymentStatuses: Record<PaymentTransaction['status'], string> = { pending: '待确认', unmatched: '待认领', partial: '部分匹配', matched: '已匹配', reconciled: '已对账', reversed: '已冲正' }

const quadrantLabels: Record<DeliveryQuadrant, string> = {
  unassessed: '待评估',
  plan: '规划区',
  fire: '救火区',
  delegate: '转移区',
  drop: '时间浪费区',
}

const quadrantGroups: { id: Exclude<DeliveryQuadrant, 'unassessed'>; action: string; icon: typeof Flame }[] = [
  { id: 'plan', action: '有计划做', icon: Clock3 },
  { id: 'fire', action: '立刻做', icon: Flame },
  { id: 'delegate', action: '给别人做', icon: Forward },
  { id: 'drop', action: '不做或归档', icon: AlertTriangle },
]

const boardGroups: { id: string; label: string; statuses: DeliveryStatus[] }[] = [
  { id: 'prepare', label: '准备', statuses: ['clarify', 'confirmed'] },
  { id: 'doing', label: '执行', statuses: ['doing', 'waiting'] },
  { id: 'review', label: '交付', statuses: ['review', 'delivered'] },
  { id: 'done', label: '完成', statuses: ['settled', 'complete', 'cancelled'] },
]

const defaultCustomer = () => ({ name: '', source: '', stage: 'lead' as CustomerStage, tier: 'normal' as CustomerTier, note: '' })
const defaultDelivery = (month: string) => ({ customerId: '', title: '', kind: 'paid' as DeliveryKind, month, dueAt: '', expected: '', acceptance: '' })
const defaultMessage = () => ({ channel: 'wechat' as MessageChannel, customerId: '', sender: '', summary: '', intent: '业务咨询', risk: 'L2' as MessageRisk, isGroup: false })
const defaultPayment = () => ({ channel: 'wechat' as PaymentChannel, customerId: '', amount: '', memo: '', paidAt: new Date().toISOString().slice(0, 10) })
const defaultPriority = () => ({ deliveryId: '', quadrant: 'unassessed' as DeliveryQuadrant, priorityReason: '', effortPoints: '0', owner: '', blocked: false })

export function OperationsPage({ data, update, report, initialSelected = '', onAnalyze, analysisAvailable }: Props) {
  const watchPolicy = useMessageWatchPolicies()
  const [tab, setTab] = useState<OperationsTab>('deliveries')
  const [deliveryView, setDeliveryView] = useState<DeliveryView>('board')
  const [month, setMonth] = useState(monthKey())
  const [query, setQuery] = useState('')
  const [modal, setModal] = useState<ModalKind>(null)
  const [selectedMessageId, setSelectedMessageId] = useState('')
  const [selectedPaymentId, setSelectedPaymentId] = useState('')
  const [customerForm, setCustomerForm] = useState(defaultCustomer)
  const [deliveryForm, setDeliveryForm] = useState(() => defaultDelivery(month))
  const [messageForm, setMessageForm] = useState(defaultMessage)
  const [paymentForm, setPaymentForm] = useState(defaultPayment)
  const [priorityForm, setPriorityForm] = useState(defaultPriority)
  const [allocationDeliveryId, setAllocationDeliveryId] = useState('')
  const [allocationAmount, setAllocationAmount] = useState('')
  const operations = data.operations

  useEffect(() => {
    if (!initialSelected) return
    if (operations.customers.some(item => item.id === initialSelected)) setTab('customers')
    if (operations.deliveries.some(item => item.id === initialSelected)) setTab('deliveries')
    if (operations.messages.some(item => item.id === initialSelected)) { setTab('messages'); setSelectedMessageId(initialSelected) }
    if (operations.payments.some(item => item.id === initialSelected)) { setTab('payments'); setSelectedPaymentId(initialSelected) }
  }, [initialSelected, operations])

  useEffect(() => {
    if (!selectedMessageId && operations.messages.length) setSelectedMessageId(operations.messages[0].id)
    if (!selectedPaymentId && operations.payments.length) setSelectedPaymentId(operations.payments[0].id)
  }, [operations.messages, operations.payments, selectedMessageId, selectedPaymentId])

  const normalizedQuery = query.trim().toLowerCase()
  const customers = useMemo(() => operations.customers.filter(item => `${item.name} ${item.source} ${item.note}`.toLowerCase().includes(normalizedQuery)), [operations.customers, normalizedQuery])
  const deliveries = useMemo(() => operations.deliveries.filter(item => item.month === month && `${item.title} ${operations.customers.find(customer => customer.id === item.customerId)?.name || ''}`.toLowerCase().includes(normalizedQuery)), [operations.customers, operations.deliveries, month, normalizedQuery])
  const messages = useMemo(() => operations.messages.filter(item => !item.isGroup && !(isChannelIsolated(watchPolicy, item.channel, item.sender)) && `${item.sender} ${item.summary} ${item.intent}`.toLowerCase().includes(normalizedQuery)), [operations.messages, normalizedQuery, watchPolicy])
  const payments = useMemo(() => operations.payments.filter(item => `${item.memo} ${operations.customers.find(customer => customer.id === item.customerId)?.name || ''}`.toLowerCase().includes(normalizedQuery)), [operations.customers, operations.payments, normalizedQuery])
  const selectedMessage = messages.find(item => item.id === selectedMessageId)
  const selectedPayment = operations.payments.find(item => item.id === selectedPaymentId)
  const pendingMessages = operations.messages.filter(item => !item.isGroup && !(isChannelIsolated(watchPolicy, item.channel, item.sender)) && ['pending', 'drafted'].includes(item.state)).length
  const unreconciledPayments = operations.payments.filter(item => !['reconciled', 'reversed'].includes(item.status)).length
  const monthCollected = operations.deliveries.filter(item => item.month === month).reduce((sum, item) => sum + deliveryCollected(operations, item.id), 0)

  const openCreate = () => {
    if (tab === 'customers') setModal('customer')
    else if (tab === 'messages') setModal('message')
    else if (tab === 'payments') setModal('payment')
    else { setDeliveryForm(defaultDelivery(month)); setModal('delivery') }
  }

  const customerName = (id: string) => operations.customers.find(item => item.id === id)?.name || '未绑定客户'
  const closeModal = () => setModal(null)

  const saveCustomer = () => {
    const timestamp = now()
    const customer: Customer = { id: uid(), ...customerForm, name: customerForm.name.trim(), source: customerForm.source.trim(), note: customerForm.note.trim(), createdAt: timestamp, updatedAt: timestamp }
    update(state => ({ ...state, operations: { ...state.operations, customers: [customer, ...state.operations.customers] } }))
    setCustomerForm(defaultCustomer())
    closeModal()
  }

  const saveDelivery = () => {
    const amount = deliveryForm.kind === 'help' ? 0 : parseMoney(deliveryForm.expected)
    if (deliveryForm.kind === 'paid' && amount === undefined) { report('请输入有效的预计金额'); return }
    const timestamp = now()
    const delivery: Delivery = {
      id: uid(), customerId: deliveryForm.customerId, title: deliveryForm.title.trim(), kind: deliveryForm.kind,
      month: deliveryForm.month, status: 'clarify', dueAt: deliveryForm.dueAt,
      expectedAmountMinor: amount || 0, acceptance: deliveryForm.acceptance.trim(), quadrant: 'unassessed',
      priorityReason: '', effortPoints: 0, owner: '', blocked: false, priorityUpdatedAt: '', priorityHistory: [],
      createdAt: timestamp, updatedAt: timestamp,
    }
    update(state => ({ ...state, operations: { ...state.operations, deliveries: [delivery, ...state.operations.deliveries] } }))
    setMonth(delivery.month)
    setDeliveryForm(defaultDelivery(delivery.month))
    closeModal()
  }

  const saveMessage = () => {
    if (isChannelIsolated(watchPolicy, messageForm.channel, messageForm.sender)) { report('该渠道会话已隔离，不能加入消息托管'); return }
    const message: ManagedMessage = {
      id: uid(), channel: messageForm.channel, customerId: messageForm.customerId, sender: messageForm.sender.trim(),
      summary: messageForm.isGroup ? '群聊已按规则过滤' : messageForm.summary.trim(), intent: messageForm.isGroup ? '群聊过滤' : messageForm.intent.trim(),
      risk: messageForm.risk, state: messageForm.isGroup ? 'ignored' : 'pending', draft: '', isGroup: messageForm.isGroup, receivedAt: now(),
    }
    update(state => ({ ...state, operations: { ...state.operations, messages: [message, ...state.operations.messages] } }))
    if (!message.isGroup) setSelectedMessageId(message.id)
    setMessageForm(defaultMessage())
    closeModal()
  }

  const savePayment = () => {
    const amount = parseMoney(paymentForm.amount)
    if (amount === undefined) { report('请输入有效的到账金额'); return }
    const payment: PaymentTransaction = {
      id: uid(), customerId: paymentForm.customerId, channel: paymentForm.channel, amountMinor: amount, currency: 'CNY',
      status: paymentForm.customerId ? 'unmatched' : 'pending', memo: paymentForm.memo.trim(), paidAt: paymentForm.paidAt, createdAt: now(),
    }
    update(state => ({ ...state, operations: { ...state.operations, payments: [payment, ...state.operations.payments] } }))
    setSelectedPaymentId(payment.id)
    setPaymentForm(defaultPayment())
    closeModal()
  }

  const updateDeliveryStatus = (id: string, status: DeliveryStatus) => update(state => ({
    ...state,
    operations: { ...state.operations, deliveries: state.operations.deliveries.map(item => item.id === id ? { ...item, status, updatedAt: now() } : item) },
  }))

  const openPriority = (delivery: Delivery) => {
    setPriorityForm({
      deliveryId: delivery.id,
      quadrant: delivery.quadrant,
      priorityReason: delivery.priorityReason,
      effortPoints: String(delivery.effortPoints),
      owner: delivery.owner,
      blocked: delivery.blocked,
    })
    setModal('priority')
  }

  const savePriority = () => {
    const effortPoints = Number(priorityForm.effortPoints)
    if (!Number.isSafeInteger(effortPoints) || effortPoints < 0) { report('计划精力必须是非负整数'); return }
    try {
      update(state => ({
        ...state,
        operations: updateDeliveryPriority(state.operations, priorityForm.deliveryId, {
          quadrant: priorityForm.quadrant,
          priorityReason: priorityForm.priorityReason,
          effortPoints,
          owner: priorityForm.owner,
          blocked: priorityForm.blocked,
        }, now()),
      }))
      closeModal()
      report('优先级评估已更新')
    } catch (reason) { report(String(reason)) }
  }

  const updateMessage = (id: string, change: Partial<ManagedMessage>) => {
    const message = operations.messages.find(item => item.id === id)
    if (message && isChannelIsolated(watchPolicy, message.channel, message.sender)) { report('该渠道会话已隔离，不能修改托管草稿'); return }
    update(state => ({
    ...state,
    operations: { ...state.operations, messages: state.operations.messages.map(item => item.id === id ? { ...item, ...change } : item) },
  }))
  }

  const allocate = () => {
    if (!selectedPayment || !allocationDeliveryId) return
    const amount = parseMoney(allocationAmount)
    if (amount === undefined) { report('请输入有效的核销金额'); return }
    try {
      update(state => ({ ...state, operations: allocatePayment(state.operations, selectedPayment.id, allocationDeliveryId, amount, uid(), now()) }))
      setAllocationAmount('')
      report('核销关系已保存')
    } catch (reason) { report(String(reason)) }
  }

  const reconcile = () => {
    if (!selectedPayment) return
    try {
      update(state => ({ ...state, operations: reconcilePayment(state.operations, selectedPayment.id) }))
      report('流水已完成对账')
    } catch (reason) { report(String(reason)) }
  }
  const currentTab = tabs.find(item => item.id === tab) || tabs[0]
  const CurrentTabIcon = currentTab.icon

  return (
    <div className="operations-page" aria-label="经营台">
      <header className="operations-header">
        <div className="operations-title">
          {tab === 'deliveries'
            ? <div className="delivery-view-switcher" role="group" aria-label="交付视图">
                <button className={deliveryView === 'board' ? 'active' : ''} onClick={() => setDeliveryView('board')} title="阶段看板"><Columns3 size={15} /><span>阶段</span></button>
                <button className={deliveryView === 'matrix' ? 'active' : ''} onClick={() => setDeliveryView('matrix')} title="四象限排期"><LayoutGrid size={15} /><span>四象限</span></button>
              </div>
            : <><CurrentTabIcon size={20} /><strong>{currentTab.label}</strong></>}
        </div>
        <div className="operations-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索当前区域" aria-label="搜索当前区域" /></div>
        <input className="month-picker" type="month" value={month} onChange={event => setMonth(event.target.value)} aria-label="经营月份" />
        <AddButton onClick={openCreate}>{tab === 'deliveries' ? '新建交付' : tab === 'customers' ? '新建客户' : tab === 'messages' ? '记录消息' : '登记流水'}</AddButton>
      </header>

      <div className="operations-tabs" role="tablist" aria-label="经营区域">
        {tabs.map(item => { const Icon = item.icon; return <button role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} key={item.id} onClick={() => setTab(item.id)}><Icon size={16} /><span>{item.label}</span>{item.id === 'messages' && pendingMessages > 0 && <em>{pendingMessages}</em>}{item.id === 'payments' && unreconciledPayments > 0 && <em>{unreconciledPayments}</em>}</button> })}
      </div>

      <section className="operations-metrics" aria-label="经营概览">
        <div><BriefcaseBusiness size={17} /><span>当月交付</span><strong>{operations.deliveries.filter(item => item.month === month).length}</strong></div>
        <div><Clock3 size={17} /><span>待回消息</span><strong>{pendingMessages}</strong></div>
        <div><AlertTriangle size={17} /><span>待对账</span><strong>{unreconciledPayments}</strong></div>
        <div><CircleDollarSign size={17} /><span>当月已核销</span><strong>{formatMoney(monthCollected)}</strong></div>
      </section>

      <div className="operations-safety"><ShieldCheck size={14} /><WechatWatchStatus /><span>自动回复：未接入</span><span>资金自动确认：关闭</span></div>

      <main className="operations-content">
        {tab === 'deliveries' && <div className="delivery-workspace">
          {deliveryView === 'board'
            ? <DeliveryBoard operations={operations} deliveries={deliveries} customerName={customerName} onStatus={updateDeliveryStatus} onPriority={openPriority} />
            : <DeliveryMatrix deliveries={deliveries} customerName={customerName} onPriority={openPriority} />}
        </div>}
        {tab === 'customers' && <CustomerTable operations={operations} customers={customers} />}
        {tab === 'messages' && <div className="operations-message-workspace"><MessageIntelligence data={data} update={update} report={report} onAnalyze={onAnalyze} analysisAvailable={analysisAvailable}/><details className="message-connection-settings"><summary>接入与隔离设置 · 微信 / QQ</summary><WechatWatch /></details><details className="message-connection-settings"><summary>原有手工消息待办</summary><MessageInbox messages={messages} filteredGroups={operations.messages.filter(item => item.isGroup).length} selected={selectedMessage} customerName={customerName} onSelect={setSelectedMessageId} onUpdate={updateMessage} /></details></div>}
        {tab === 'payments' && <PaymentLedger operations={operations} payments={payments} selected={selectedPayment} customerName={customerName} onSelect={id => { setSelectedPaymentId(id); setAllocationDeliveryId(''); setAllocationAmount('') }} allocationDeliveryId={allocationDeliveryId} allocationAmount={allocationAmount} onAllocationDelivery={setAllocationDeliveryId} onAllocationAmount={setAllocationAmount} onAllocate={allocate} onReconcile={reconcile} />}
      </main>

      {modal === 'customer' && <Modal title="新建客户" onClose={closeModal}><form onSubmit={event => { event.preventDefault(); saveCustomer() }}><Field label="客户名称"><input autoFocus required value={customerForm.name} onChange={event => setCustomerForm({ ...customerForm, name: event.target.value })} /></Field><div className="operations-form-grid"><Field label="客户来源"><input required value={customerForm.source} onChange={event => setCustomerForm({ ...customerForm, source: event.target.value })} placeholder="介绍、微信搜索、抖音…" /></Field><Field label="人工标记"><select value={customerForm.tier} onChange={event => setCustomerForm({ ...customerForm, tier: event.target.value as CustomerTier })}>{Object.entries(customerTiers).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field></div><Field label="关系阶段"><select value={customerForm.stage} onChange={event => setCustomerForm({ ...customerForm, stage: event.target.value as CustomerStage })}>{Object.entries(customerStages).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field><Field label="备注"><textarea rows={3} value={customerForm.note} onChange={event => setCustomerForm({ ...customerForm, note: event.target.value })} /></Field><ModalActions onClose={closeModal} disabled={!customerForm.name.trim() || !customerForm.source.trim()} /></form></Modal>}

      {modal === 'delivery' && <Modal title="新建交付" onClose={closeModal}><form onSubmit={event => { event.preventDefault(); saveDelivery() }}><Field label="交付名称"><input autoFocus required value={deliveryForm.title} onChange={event => setDeliveryForm({ ...deliveryForm, title: event.target.value })} /></Field><div className="operations-form-grid"><Field label="客户"><select required value={deliveryForm.customerId} onChange={event => setDeliveryForm({ ...deliveryForm, customerId: event.target.value })}><option value="">选择客户</option>{operations.customers.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field><Field label="类型"><select value={deliveryForm.kind} onChange={event => setDeliveryForm({ ...deliveryForm, kind: event.target.value as DeliveryKind })}><option value="paid">收费交付</option><option value="help">免费帮忙</option></select></Field></div><div className="operations-form-grid"><Field label="管理月份"><input type="month" required value={deliveryForm.month} onChange={event => setDeliveryForm({ ...deliveryForm, month: event.target.value })} /></Field><Field label="计划交付日"><input type="date" value={deliveryForm.dueAt} onChange={event => setDeliveryForm({ ...deliveryForm, dueAt: event.target.value })} /></Field></div>{deliveryForm.kind === 'paid' && <Field label="预计金额（元）"><input required inputMode="decimal" value={deliveryForm.expected} onChange={event => setDeliveryForm({ ...deliveryForm, expected: event.target.value })} placeholder="0.00" /></Field>}<Field label="验收口径"><textarea rows={3} value={deliveryForm.acceptance} onChange={event => setDeliveryForm({ ...deliveryForm, acceptance: event.target.value })} /></Field><ModalActions onClose={closeModal} disabled={!deliveryForm.title.trim() || !deliveryForm.customerId || (deliveryForm.kind === 'paid' && !deliveryForm.expected.trim())} /></form></Modal>}

      {modal === 'priority' && <Modal title="评估交付优先级" onClose={closeModal}><form onSubmit={event => { event.preventDefault(); savePriority() }}><Field label="四象限"><select autoFocus value={priorityForm.quadrant} onChange={event => setPriorityForm({ ...priorityForm, quadrant: event.target.value as DeliveryQuadrant })}>{Object.entries(quadrantLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field><Field label="判断依据"><textarea required={priorityForm.quadrant !== 'unassessed'} rows={3} value={priorityForm.priorityReason} onChange={event => setPriorityForm({ ...priorityForm, priorityReason: event.target.value })} placeholder="客户承诺、截止时间、依赖、等待成本或复用价值" /></Field><div className="operations-form-grid"><Field label="计划精力点"><input type="number" min="0" step="1" value={priorityForm.effortPoints} onChange={event => setPriorityForm({ ...priorityForm, effortPoints: event.target.value })} /></Field><Field label="负责人"><input value={priorityForm.owner} onChange={event => setPriorityForm({ ...priorityForm, owner: event.target.value })} placeholder={priorityForm.quadrant === 'delegate' ? '转交负责人' : '本人或协作者'} /></Field></div><label className="operations-check"><input type="checkbox" checked={priorityForm.blocked} onChange={event => setPriorityForm({ ...priorityForm, blocked: event.target.checked })} />当前存在阻塞</label><ModalActions onClose={closeModal} disabled={priorityForm.quadrant !== 'unassessed' && !priorityForm.priorityReason.trim()} /></form></Modal>}

      {modal === 'message' && <Modal title="记录消息待办" onClose={closeModal}><form onSubmit={event => { event.preventDefault(); saveMessage() }}><div className="operations-form-grid"><Field label="渠道"><select value={messageForm.channel} onChange={event => setMessageForm({ ...messageForm, channel: event.target.value as MessageChannel })}>{Object.entries(messageChannels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field><Field label="客户"><select value={messageForm.customerId} onChange={event => setMessageForm({ ...messageForm, customerId: event.target.value })}><option value="">未绑定</option>{operations.customers.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field></div><Field label="发件人"><input required value={messageForm.sender} onChange={event => setMessageForm({ ...messageForm, sender: event.target.value })} /></Field><label className="operations-check"><input type="checkbox" checked={messageForm.isGroup} onChange={event => setMessageForm({ ...messageForm, isGroup: event.target.checked })} />群聊，仅记录过滤结果</label>{!messageForm.isGroup && <><Field label="内容摘要"><textarea required rows={3} value={messageForm.summary} onChange={event => setMessageForm({ ...messageForm, summary: event.target.value })} /></Field><div className="operations-form-grid"><Field label="意图"><input value={messageForm.intent} onChange={event => setMessageForm({ ...messageForm, intent: event.target.value })} /></Field><Field label="风险"><select value={messageForm.risk} onChange={event => setMessageForm({ ...messageForm, risk: event.target.value as MessageRisk })}><option value="L1">L1 安全回执</option><option value="L2">L2 业务推进</option><option value="L3">L3 承诺与资金</option><option value="L4">L4 敏感或异常</option></select></Field></div></>}<ModalActions onClose={closeModal} disabled={!messageForm.sender.trim() || (!messageForm.isGroup && !messageForm.summary.trim())} /></form></Modal>}

      {modal === 'payment' && <Modal title="登记资金流水" onClose={closeModal}><form onSubmit={event => { event.preventDefault(); savePayment() }}><div className="operations-form-grid"><Field label="渠道"><select value={paymentForm.channel} onChange={event => setPaymentForm({ ...paymentForm, channel: event.target.value as PaymentChannel })}>{Object.entries(paymentChannels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field><Field label="客户"><select value={paymentForm.customerId} onChange={event => setPaymentForm({ ...paymentForm, customerId: event.target.value })}><option value="">待认领</option>{operations.customers.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field></div><div className="operations-form-grid"><Field label="到账金额（元）"><input autoFocus required inputMode="decimal" value={paymentForm.amount} onChange={event => setPaymentForm({ ...paymentForm, amount: event.target.value })} placeholder="0.00" /></Field><Field label="到账日期"><input type="date" required value={paymentForm.paidAt} onChange={event => setPaymentForm({ ...paymentForm, paidAt: event.target.value })} /></Field></div><Field label="备注"><textarea rows={3} value={paymentForm.memo} onChange={event => setPaymentForm({ ...paymentForm, memo: event.target.value })} placeholder="阶段款、红包说明或转账备注" /></Field><ModalActions onClose={closeModal} disabled={!paymentForm.amount.trim() || !paymentForm.paidAt} /></form></Modal>}
    </div>
  )
}

function ModalActions({ onClose, disabled }: { onClose: () => void; disabled: boolean }) {
  return <div className="modal-actions"><Button onClick={onClose}>取消</Button><Button type="submit" variant="primary" disabled={disabled}>保存</Button></div>
}

function DeliveryCard({ operations, item, customerName, onStatus, onPriority }: { operations?: AppData['operations']; item: Delivery; customerName: (id: string) => string; onStatus?: (id: string, status: DeliveryStatus) => void; onPriority: (delivery: Delivery) => void }) {
  const collected = operations ? deliveryCollected(operations, item.id) : 0
  return <article className={`delivery-card quadrant-${item.quadrant}`}>
    <div className="delivery-card-top"><span className={`kind ${item.kind}`}>{item.kind === 'paid' ? '收费' : '帮忙'}</span><small>{customerName(item.customerId)}</small><button className="delivery-priority-edit" onClick={() => onPriority(item)} title="编辑四象限与计划投入" aria-label={`编辑 ${item.title} 优先级`}><Pencil size={13} /></button></div>
    <h3>{item.title}</h3>
    <div className="delivery-priority-line"><span>{quadrantLabels[item.quadrant]}</span>{item.effortPoints > 0 && <small>{item.effortPoints} 点</small>}{item.owner && <small>{item.owner}</small>}{item.blocked && <strong>阻塞</strong>}</div>
    {item.priorityReason && <p title={item.priorityReason}>{item.priorityReason}</p>}
    {!item.priorityReason && item.acceptance && <p>{item.acceptance}</p>}
    {operations && <div className="delivery-money"><span>{item.kind === 'paid' ? `${formatMoney(collected)} / ${formatMoney(item.expectedAmountMinor)}` : '不计收益'}</span><span>{item.dueAt || '未设日期'}</span></div>}
    {onStatus && <select aria-label={`${item.title}状态`} value={item.status} onChange={event => onStatus(item.id, event.target.value as DeliveryStatus)}>{Object.entries(deliveryStatuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select>}
  </article>
}

function DeliveryBoard({ operations, deliveries, customerName, onStatus, onPriority }: { operations: AppData['operations']; deliveries: Delivery[]; customerName: (id: string) => string; onStatus: (id: string, status: DeliveryStatus) => void; onPriority: (delivery: Delivery) => void }) {
  if (!deliveries.length) return <Empty icon={<BriefcaseBusiness size={30} />} title="本月还没有交付" text="创建客户交付或免费帮忙事项后，会在这里按阶段推进。" />
  return <div className="delivery-board">{boardGroups.map(group => <section className="delivery-column" key={group.id}><header><strong>{group.label}</strong><span>{deliveries.filter(item => group.statuses.includes(item.status)).length}</span></header><div className="delivery-column-scroll">{deliveries.filter(item => group.statuses.includes(item.status)).map(item => <DeliveryCard operations={operations} item={item} customerName={customerName} onStatus={onStatus} onPriority={onPriority} key={item.id} />)}</div></section>)}</div>
}

function DeliveryMatrix({ deliveries, customerName, onPriority }: { deliveries: Delivery[]; customerName: (id: string) => string; onPriority: (delivery: Delivery) => void }) {
  if (!deliveries.length) return <Empty icon={<LayoutGrid size={30} />} title="本月还没有交付" text="创建交付后再评估重要性、紧急性与计划投入。" />
  const effort = quadrantEffort(deliveries)
  const unassessed = deliveries.filter(item => item.quadrant === 'unassessed')
  return <div className="delivery-matrix-wrap">
    {unassessed.length > 0 && <section className="unassessed-deliveries"><header><strong>待评估</strong><span>{unassessed.length} 项需要判断依据</span></header><div>{unassessed.map(item => <DeliveryCard item={item} customerName={customerName} onPriority={onPriority} key={item.id} />)}</div></section>}
    <div className="delivery-matrix">{quadrantGroups.map(group => { const Icon = group.icon; const items = deliveries.filter(item => item.quadrant === group.id); const summary = effort[group.id]; return <section className={`quadrant-panel ${group.id}`} key={group.id}><header><div><Icon size={16} /><strong>{quadrantLabels[group.id]}</strong><span>{group.action}</span></div><div className="quadrant-share"><strong>{summary.percent}%</strong><span>目标 {summary.target}% · {summary.points} 点</span></div></header><div className="quadrant-items">{items.map(item => <DeliveryCard item={item} customerName={customerName} onPriority={onPriority} key={item.id} />)}{!items.length && <p className="muted">暂无交付</p>}</div></section> })}</div>
  </div>
}

function CustomerTable({ operations, customers }: { operations: AppData['operations']; customers: Customer[] }) {
  if (!customers.length) return <Empty icon={<Users size={30} />} title="还没有客户记录" text="从一个可识别的来源建立客户，再把消息、交付和资金关联起来。" />
  return <div className="operations-table customer-table"><div className="operations-table-head"><span>客户</span><span>来源</span><span>阶段</span><span>当前关注</span><span>最近更新</span></div>{customers.map(item => { const attention = customerAttention(operations, item); return <div className="operations-table-row" key={item.id}><span><strong>{item.name}</strong><small>{customerTiers[item.tier]}</small></span><span>{item.source}</span><span>{customerStages[item.stage]}</span><span className={`attention ${attention.level}`} title={attention.reasons.join('；')}><i />{attention.level === 'focus' ? '重点' : attention.level === 'attention' ? '关注' : '普通'}<small>{attention.score}</small></span><span>{dateLabel(item.updatedAt)}</span></div> })}</div>
}

function MessageInbox({ messages, filteredGroups, selected, customerName, onSelect, onUpdate }: { messages: ManagedMessage[]; filteredGroups: number; selected?: ManagedMessage; customerName: (id: string) => string; onSelect: (id: string) => void; onUpdate: (id: string, change: Partial<ManagedMessage>) => void }) {
  if (!messages.length) return <Empty icon={<MessageSquareText size={30} />} title="消息待办为空" text={filteredGroups ? `${filteredGroups} 个群聊记录已过滤。` : '记录需要处理的私聊后，可以生成草稿并跟踪回执。'} />
  return <div className="message-workspace"><section className="message-list"><header><strong>待办会话</strong>{filteredGroups > 0 && <span>{filteredGroups} 个群聊已过滤</span>}</header>{messages.map(item => <button className={selected?.id === item.id ? 'active' : ''} onClick={() => onSelect(item.id)} key={item.id}><span className={`risk ${item.risk.toLowerCase()}`}>{item.risk}</span><div><strong>{item.sender}</strong><p>{item.summary}</p><small>{messageChannels[item.channel]} · {dateLabel(item.receivedAt)}</small></div><i className={`message-state ${item.state}`} /></button>)}</section>{selected && <section className="message-detail"><header><div><strong>{selected.sender}</strong><span>{customerName(selected.customerId)} · {selected.intent}</span></div><span className={`risk ${selected.risk.toLowerCase()}`}>{selected.risk}</span></header><div className="message-summary"><p>{selected.summary}</p></div><Field label="回复草稿"><textarea rows={6} value={selected.draft} onChange={event => onUpdate(selected.id, { draft: event.target.value, state: event.target.value.trim() ? 'drafted' : 'pending' })} placeholder={selected.risk === 'L1' ? '你好啊，有什么事情吗？' : '根据客户和交付上下文准备回复…'} /></Field><footer><span className="muted">当前为手工记录，不会发送到外部渠道。</span><div className="row"><Button onClick={() => onUpdate(selected.id, { state: 'ignored' })}>忽略</Button><Button variant="primary" onClick={() => onUpdate(selected.id, { state: 'handled' })}>标记已处理</Button></div></footer></section>}</div>
}

function PaymentLedger({ operations, payments, selected, customerName, onSelect, allocationDeliveryId, allocationAmount, onAllocationDelivery, onAllocationAmount, onAllocate, onReconcile }: { operations: AppData['operations']; payments: PaymentTransaction[]; selected?: PaymentTransaction; customerName: (id: string) => string; onSelect: (id: string) => void; allocationDeliveryId: string; allocationAmount: string; onAllocationDelivery: (id: string) => void; onAllocationAmount: (value: string) => void; onAllocate: () => void; onReconcile: () => void }) {
  if (!payments.length) return <Empty icon={<WalletCards size={30} />} title="还没有资金流水" text="手工登记实际资金事实，再关联客户和交付，不会根据消息自动认定到账。" />
  const allocated = selected ? paymentAllocated(operations, selected.id) : 0
  const remaining = selected ? selected.amountMinor - allocated : 0
  const allocations = selected ? operations.allocations.filter(item => item.transactionId === selected.id) : []
  const candidateDeliveries = operations.deliveries.filter(item => !['cancelled', 'complete'].includes(item.status) && (!selected?.customerId || item.customerId === selected.customerId))
  return <div className="payment-workspace"><section className="payment-list"><header><strong>资金流水</strong><span>{payments.length} 笔</span></header>{payments.map(item => <button className={selected?.id === item.id ? 'active' : ''} onClick={() => onSelect(item.id)} key={item.id}><div><strong>{formatMoney(item.amountMinor)}</strong><span>{paymentChannels[item.channel]}</span></div><p>{customerName(item.customerId)} · {item.memo || '无备注'}</p><footer><small>{item.paidAt}</small><span className={`payment-status ${item.status}`}>{paymentStatuses[item.status]}</span></footer></button>)}</section>{selected && <section className="payment-detail"><header><div><strong>{formatMoney(selected.amountMinor)}</strong><span>{customerName(selected.customerId)} · {paymentChannels[selected.channel]}</span></div><span className={`payment-status ${selected.status}`}>{paymentStatuses[selected.status]}</span></header><div className="payment-progress"><div><span style={{ width: `${Math.min(100, selected.amountMinor ? allocated / selected.amountMinor * 100 : 0)}%` }} /></div><p><span>已核销 {formatMoney(allocated)}</span><span>剩余 {formatMoney(remaining)}</span></p></div><div className="allocation-list">{allocations.map(item => <div key={item.id}><Link2 size={13} /><span>{operations.deliveries.find(delivery => delivery.id === item.deliveryId)?.title || '交付已移除'}</span><strong>{formatMoney(item.amountMinor)}</strong></div>)}{!allocations.length && <p className="muted">尚未关联交付</p>}</div>{remaining > 0 && <div className="allocation-form"><select aria-label="选择核销交付" value={allocationDeliveryId} onChange={event => onAllocationDelivery(event.target.value)}><option value="">选择交付</option>{candidateDeliveries.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}</select><input aria-label="核销金额" inputMode="decimal" value={allocationAmount} onChange={event => onAllocationAmount(event.target.value)} placeholder={`${(remaining / 100).toFixed(2)} 元`} /><Button variant="primary" disabled={!allocationDeliveryId || !allocationAmount.trim()} onClick={onAllocate}>核销</Button></div>}<footer><span className="muted">完整核销后才可确认对账。</span><Button onClick={onReconcile} disabled={remaining !== 0 || selected.status === 'reconciled'}><CheckCircle2 size={15} />确认对账</Button></footer></section>}</div>
}
