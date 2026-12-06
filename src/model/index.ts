/**
 * 工作台领域模型与本地状态校验。
 * 这里只描述数据结构与纯函数，不直接访问 Tauri / 引擎。
 *
 * Verification 类型用相对 import() 引用，避免与 features/mission/verification 形成顶层循环依赖。
 */

/** 壳层页面标识；设置属于固定入口，其余工作页面由顶部导航承载。 */
import { validateAgentCenter, withMissionIdentities } from '../features/mission/agent-center.ts'
import { validateExplorations } from '../features/exploration/exploration.ts'
import { validateSceneSessions } from '../features/mission/scene-sessions.ts'
import { validateSessionRounds } from '../features/mission/session-rounds.ts'
import { validateProgramWorkspace } from '../features/mission/program-workspace.ts'
import { validateWorkReports } from '../features/reports/work-reports.ts'
import { validateFactoryLedger } from '../features/engine-presets/factory-presets.ts'
import { validateWorkLedger } from '../features/mission/work-ledger.ts'
import { validateCommandJournal } from '../features/commands/commands.ts'
import { emptyMessageCenter, validateMessageCenter } from '../features/operations/message-center.ts'
import { workspaceRoots } from '../config/path-environment.ts'
import { validateSelfIteration } from '../features/self-iteration/self-iteration.ts'
import { validateRestartRecovery } from '../features/mission/restart-recovery.ts'
import { validDocumentWorkshop, type DocumentWorkshop } from '../features/documents/document-workshop-model.ts'
import { validateWorkbenchChats, type WorkbenchChats } from '../features/chat/workbench-workspaces.ts'

export type Page =
  | 'home'
  | 'neural'
  | 'chat'
  | 'operations'
  | 'learning'
  | 'exploration'
  | 'self-iteration'
  | 'documents'
  | 'blender'
  | 'drawing'
  | 'knowledge'
  | 'tasks'
  | 'review'
  | 'settings'

export const fixedNavigationOrder: Page[] = ['home', 'chat']
export const isFixedNavigationPage = (page: Page) => fixedNavigationOrder.includes(page)

export const defaultNavigationOrder: Page[] = [
  ...fixedNavigationOrder, 'neural', 'review', 'operations',
  'documents', 'blender', 'drawing', 'learning', 'knowledge', 'tasks', 'exploration', 'self-iteration',
]

/** 固定入口始终在前；保留其余入口的自定义顺序，补齐旧快照缺项。 */
export function normalizeNavigationOrder(value: unknown): Page[] {
  const pages = new Set<Page>(defaultNavigationOrder)
  const valid = Array.isArray(value)
    ? value.filter((item): item is Page => typeof item === 'string' && pages.has(item as Page))
    : []
  const movable = valid.filter(page => !isFixedNavigationPage(page))
  return [...fixedNavigationOrder, ...new Set(movable), ...defaultNavigationOrder.filter(page => !isFixedNavigationPage(page) && !movable.includes(page))]
}

export type Theme = 'dark' | 'light'

/** 工作场景：绑定目录与主题色，供目标路由与检查器展示。 */
export interface Scene {
  id: string
  title: string
  description: string
  directory: string
  color: string
}

export interface Document {
  id: string
  title: string
  body: string
  sceneId: string
  updatedAt: string
  exportedPath?: string
  exportedRevision?: string
  sourceRoot?: string
  workshop?: DocumentWorkshop
}

export interface LearningNote {
  id: string
  timestamp: string
  body: string
  createdAt: string
}

export interface Learning {
  id: string
  title: string
  url: string
  notes: LearningNote[]
  summary: string
  createdAt: string
  sceneId?: string
  directory?: string
  sessionId?: string
  missionId?: string
  exportedPath?: string
  exportedRevision?: string
}

export type TaskPriority = 'urgent' | 'normal'

export interface Task {
  id: string
  title: string
  detail: string
  sceneId: string
  status: 'todo' | 'doing' | 'done'
  priority?: TaskPriority
  commandId?: string
  createdAt: string
  updatedAt: string
}

/** 回顾记录，与 orchestrator / missions 文案保持一致。 */
export interface Review {
  id: string
  title: string
  evidence: string
  learned: string
  next: string
  createdAt: string
}


/** 目标图谱节点，与 orchestrator / missions 文案保持一致。 */
export interface GraphNode {
  id: string
  title: string
  kind: 'input' | 'read' | 'agent' | 'review' | 'output'
  detail: string
}

export interface Graph {
  nodes: GraphNode[]
  edges: { from: string; to: string }[]
}

/** 目标生命周期状态，与 orchestrator / missions 文案保持一致。 */
export type MissionStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'input'
  | 'verify'
  | 'error'
  | 'cancelled'
  | 'recovering'

/* 目标执行记录，与 orchestrator / missions 文案保持一致。 */
export interface Mission {
  taskCode?: string
  agentName?: string
  id: string
  requestId: string
  sessionId: string
  title: string
  goal: string
  sceneId: string
  directory: string
  mode: string
  status: MissionStatus
  createdAt: string
  updatedAt: string
  lastError?: string
  inputKind?: 'continuation' | 'followup'
  attempts?: {
    requestId: string
    status: MissionStatus
    endedAt: string
    lastError?: string
    verification?: import('../features/mission/verification.ts').Verification
  }[]
  verification?: import('../features/mission/verification.ts').Verification
}

/** 关闭主窗口时的行为：询问 / 托盘 / 直接退出。 */
export type CloseBehavior = 'ask' | 'tray' | 'quit'

/** 工作通知与业务快照同存便携数据库，读取历史不重新生成通知。 */
export interface WorkNotification {
  sessionId?: string
  id: string
  kind: 'mission' | 'task'
  entityId: string
  sceneId: string
  event: string
  title: string
  detail: string
  level: 'info' | 'success' | 'warning' | 'error'
  createdAt: string
  read: boolean
}

export type CustomerStage = 'lead' | 'contacted' | 'confirming' | 'active' | 'repeat' | 'paused' | 'lost'
export type CustomerTier = 'normal' | 'important' | 'watch'

export interface Customer {
  id: string
  name: string
  source: string
  stage: CustomerStage
  tier: CustomerTier
  note: string
  createdAt: string
  updatedAt: string
}

export type DeliveryKind = 'paid' | 'help'
export type DeliveryStatus = 'clarify' | 'confirmed' | 'doing' | 'waiting' | 'review' | 'delivered' | 'settled' | 'complete' | 'cancelled'
export type DeliveryQuadrant = 'unassessed' | 'plan' | 'fire' | 'delegate' | 'drop'

export interface DeliveryQuadrantChange {
  from: DeliveryQuadrant
  to: DeliveryQuadrant
  reason: string
  changedAt: string
}

export interface Delivery {
  id: string
  customerId: string
  title: string
  kind: DeliveryKind
  month: string
  status: DeliveryStatus
  dueAt: string
  expectedAmountMinor: number
  acceptance: string
  quadrant: DeliveryQuadrant
  priorityReason: string
  effortPoints: number
  owner: string
  blocked: boolean
  priorityUpdatedAt: string
  priorityHistory: DeliveryQuadrantChange[]
  createdAt: string
  updatedAt: string
}

export type MessageChannel = 'wechat' | 'qq' | 'douyin' | 'other'
export type MessageRisk = 'L1' | 'L2' | 'L3' | 'L4'
export type MessageState = 'pending' | 'drafted' | 'handled' | 'ignored'

export interface ManagedMessage {
  id: string
  channel: MessageChannel
  customerId: string
  sender: string
  summary: string
  intent: string
  risk: MessageRisk
  state: MessageState
  draft: string
  isGroup: boolean
  receivedAt: string
}

export type PaymentChannel = 'wechat' | 'alipay' | 'bank' | 'cash' | 'other'
export type PaymentStatus = 'pending' | 'unmatched' | 'partial' | 'matched' | 'reconciled' | 'reversed'

export interface PaymentTransaction {
  id: string
  customerId: string
  channel: PaymentChannel
  amountMinor: number
  currency: 'CNY'
  status: PaymentStatus
  memo: string
  paidAt: string
  createdAt: string
}

export interface PaymentAllocation {
  id: string
  transactionId: string
  deliveryId: string
  amountMinor: number
  createdAt: string
}

export interface OperationsData {
  messageCenter?: import('../features/operations/message-center.ts').MessageCenterState
  customers: Customer[]
  deliveries: Delivery[]
  messages: ManagedMessage[]
  payments: PaymentTransaction[]
  allocations: PaymentAllocation[]
}

export const emptyOperations = (): OperationsData => ({
  messageCenter: emptyMessageCenter(),
  customers: [],
  deliveries: [],
  messages: [],
  payments: [],
  allocations: [],
})

/** 本地持久化的工作台快照（SQLite 状态的前端投影）。 */
export interface AppData {
  workbenchChats?: WorkbenchChats
  restartRecovery?: import('../features/mission/restart-recovery.ts').RestartRecovery
  selfIteration?: import('../features/self-iteration/self-iteration.ts').SelfIteration
  factoryPresets?: import('../features/engine-presets/factory-presets.ts').FactoryLedger
  programWorkspace?: import('../features/mission/program-workspace.ts').ProgramWorkspace
  workReports?: import('../features/reports/work-reports.ts').WorkReports
  schema: 1
  portableRoot: string
  layoutVersion?: 1 | 2
  theme: Theme
  /** 点击窗口关闭后的默认动作；ask 表示每次询问。 */
  closeBehavior: CloseBehavior
  /** 仅用于一次性迁移官方默认排序，迁移后继续保留用户拖拽结果。 */
  navigationVersion: 2
  navigationOrder: Page[]
  sceneId: string
  scenes: Scene[]
  documents: Document[]
  documentDirectories?: Record<string, string>
  learning: Learning[]
  explorations?: import('../features/exploration/exploration.ts').Exploration[]
  tasks: Task[]
  reviews: Review[]
  graph: Graph
  missions: Mission[]
  notifications: WorkNotification[]
  agentCenter?: import('../features/mission/agent-center.ts').AgentCenterState
  sceneSessions?: import('../features/mission/scene-sessions.ts').SceneSessionBinding[]
  sessionRounds?: import('../features/mission/session-rounds.ts').SessionRound[]
  workLedger?: import('../features/mission/work-ledger.ts').WorkLedger
  commandJournal?: import('../features/commands/commands.ts').CommandReceipt[]
  operations: OperationsData
}

export interface EngineStatus {
  status: string
  connected?: boolean
  generation?: number
  version?: string
  message?: string
  lastError?: string
  startupStage?: string
  startupElapsedMs?: number
  lastStartupMs?: number
  pid?: number
  port?: number
}

export interface LogChannelPolicy {
  enabled: boolean
  retentionDays: number
  maxTotalMib: number
}

export interface LogChannelStatus extends LogChannelPolicy {
  totalBytes: number
  fileCount: number
  oldestDate?: string
}

export interface LogStatus {
  rootDir: string
  policy: {
    runtime: LogChannelPolicy
    audit: LogChannelPolicy
    safety: LogChannelPolicy
  }
  runtime: LogChannelStatus
  audit: LogChannelStatus
  safety: LogChannelStatus
  totalBytes: number
  fileCount: number
  writeFailures: number
  rejectedEvents: number
  debugActive: boolean
  debugUntil?: string
  lastMaintenance?: string
}

/** 启动时由原生侧返回的便携根与引擎状态。 */
export interface Bootstrap {
  root: string
  dataDir: string
  workspaceDir: string
  defaultWorkspaceDir?: string
  sceneWorkspacesDir?: string
  layoutVersion?: 1 | 2
  engineHome: string
  version: string
  state: unknown
  revision: number
  engine: EngineStatus
}

export const uid = () => crypto.randomUUID()
export const now = () => new Date().toISOString()

export const sceneTemplates = [
  { id: 'daily', title: '日常工作', description: '收集想法，推进今天的工作', color: '#4f8cff' },
  { id: 'learning', title: '学习研究', description: '从视频与资料走向自己的知识', color: '#34c98f' },
  { id: 'writing', title: '文档创作', description: '组织观点，写出可以交付的作品', color: '#e5b355' },
  { id: 'development', title: '研发实验', description: '构建、验证、复盘与迭代', color: '#b07cff' },
]

/** 空工作区默认数据；工作区片段由前端环境逻辑键映射到统一布局合同。 */
export function initialData(root: string, layoutVersion: 1 | 2 = 1): AppData {
  const roots = workspaceRoots(root, layoutVersion)
  return {
    schema: 1,
    portableRoot: root,
    layoutVersion,
    theme: 'dark',
    closeBehavior: 'ask',
    navigationVersion: 2,
    navigationOrder: [...defaultNavigationOrder],
    sceneId: 'daily',
    scenes: sceneTemplates.map((scene) => ({
      ...scene,
      directory: `${roots.scenes}\\${scene.id}`,
    })),
    documents: [],
    learning: [],
    explorations: [],
    tasks: [],
    reviews: [],
    missions: [],
    notifications: [],
    operations: emptyOperations(),
    graph: { nodes: [], edges: [] },
  }
}

/**
 * 将磁盘/SQLite 读出的未知值校验并迁移为当前 AppData。
 * 失败时抛出可读错误，调用方应保留原数据并提示从备份恢复。
 */
export function hydrate(value: unknown, root: string, layoutVersion?: 1 | 2): AppData {
  if (value === null || value === undefined) return initialData(root, layoutVersion)
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('工作台数据格式无法识别。原数据已保留，请从数据目录备份恢复。')
  }
  if (Object.keys(value).length === 0) return initialData(root, layoutVersion)

  const data = { ...value } as Partial<AppData>
  if (data.layoutVersion !== undefined && data.layoutVersion !== 1 && data.layoutVersion !== 2) throw new Error('目录布局版本无法识别，原数据已保留')
  if (data.missions === undefined) data.missions = []
  if (data.notifications === undefined) data.notifications = []
  if (data.operations === undefined) data.operations = emptyOperations()
  if (data.navigationVersion !== 2) {
    data.navigationVersion = 2
    data.navigationOrder = [...defaultNavigationOrder]
  } else {
    data.navigationOrder = normalizeNavigationOrder(data.navigationOrder)
  }

  const shapeOk =
    data.schema === 1 &&
    Array.isArray(data.missions) &&
    Array.isArray(data.notifications) &&
    data.operations &&
    Array.isArray(data.operations.customers) &&
    Array.isArray(data.operations.deliveries) &&
    Array.isArray(data.operations.messages) &&
    Array.isArray(data.operations.payments) &&
    Array.isArray(data.operations.allocations) &&
    Array.isArray(data.scenes) &&
    Array.isArray(data.documents) &&
    Array.isArray(data.learning) &&
    Array.isArray(data.tasks) &&
    Array.isArray(data.reviews) &&
    data.graph &&
    Array.isArray(data.graph.nodes) &&
    Array.isArray(data.graph.edges)

  if (!shapeOk) {
    throw new Error('工作台数据格式无法识别。请从数据目录备份恢复，原数据已保留。')
  }

  // shapeOk 已确认数组与 graph 存在，收窄后供字段校验使用。
  const scenes = data.scenes as Scene[]
  const documents = data.documents as Document[]
  const learning = data.learning as Learning[]
  const tasks = data.tasks as Task[]
  const reviews = data.reviews as Review[]
  const missions = data.missions as Mission[]
  const notifications = data.notifications as WorkNotification[]
  data.agentCenter = validateAgentCenter(data.agentCenter)
  data.sceneSessions = validateSceneSessions(data.sceneSessions)
  data.sessionRounds = validateSessionRounds(data.sessionRounds)
  data.programWorkspace = validateProgramWorkspace(data.programWorkspace)
  data.workReports = validateWorkReports(data.workReports)
  data.factoryPresets = validateFactoryLedger(data.factoryPresets)
  data.workLedger = validateWorkLedger(data.workLedger)
  data.commandJournal = validateCommandJournal(data.commandJournal)
  data.explorations = validateExplorations(data.explorations)
  data.selfIteration = validateSelfIteration(data.selfIteration)
  data.workbenchChats = validateWorkbenchChats(data.workbenchChats)
  data.restartRecovery = validateRestartRecovery(data.restartRecovery)
  const rawOperations = data.operations as OperationsData
  const operations: OperationsData = {
    ...rawOperations,
    messageCenter: validateMessageCenter(rawOperations.messageCenter),
    deliveries: rawOperations.deliveries.map(delivery => ({
      quadrant: 'unassessed',
      priorityReason: '',
      effortPoints: 0,
      owner: '',
      blocked: false,
      priorityUpdatedAt: '',
      priorityHistory: [],
      ...(delivery as Partial<Delivery>),
    } as Delivery)),
  }
  data.operations = operations
  const graph = data.graph as Graph

  const isRecord = (item: unknown): item is Record<string, unknown> =>
    Boolean(item && typeof item === 'object' && !Array.isArray(item))

  const strings = (item: Record<string, unknown>, keys: string[]) =>
    keys.every((key) => typeof item[key] === 'string')

  const rows = (items: unknown[], keys: string[]) =>
    items.every((item) => isRecord(item) && strings(item, keys))

  const uniqueIds = (items: { id: string }[]) =>
    items.every((item) => item.id.length > 0) &&
    new Set(items.map((item) => item.id)).size === items.length

  const valid =
    typeof data.portableRoot === 'string' &&
    typeof data.sceneId === 'string' &&
    (data.theme === 'dark' || data.theme === 'light') &&
    scenes.length > 0 &&
    rows(scenes, ['id', 'title', 'description', 'directory', 'color']) &&
    rows(documents, ['id', 'title', 'body', 'sceneId', 'updatedAt']) &&
    (data.documentDirectories === undefined || (isRecord(data.documentDirectories) && Object.values(data.documentDirectories).every(value => typeof value === 'string'))) &&
    documents.every(
      (doc) =>
        (doc.exportedPath === undefined || typeof doc.exportedPath === 'string') &&
        (doc.sourceRoot === undefined || typeof doc.sourceRoot === 'string') &&
        (doc.workshop === undefined || validDocumentWorkshop(doc.workshop)) &&
        (doc.exportedRevision === undefined || typeof doc.exportedRevision === 'string'),
    ) &&
    rows(learning, ['id', 'title', 'url', 'summary', 'createdAt']) &&
    learning.every(
      (item) =>
        (['sceneId', 'directory', 'sessionId', 'missionId', 'exportedPath', 'exportedRevision'] as const).every(key => item[key] === undefined || typeof item[key] === 'string') &&
        Array.isArray(item.notes) &&
        rows(item.notes, ['id', 'timestamp', 'body', 'createdAt']) &&
        uniqueIds(item.notes),
    ) &&
    rows(tasks, ['id', 'title', 'detail', 'sceneId', 'status', 'createdAt', 'updatedAt']) &&
    tasks.every((task) => ['todo', 'doing', 'done'].includes(task.status) && (task.priority === undefined || ['urgent', 'normal'].includes(task.priority)) && (task.commandId === undefined || typeof task.commandId === 'string')) &&
    rows(reviews, ['id', 'title', 'evidence', 'learned', 'next', 'createdAt']) &&
    rows(graph.nodes, ['id', 'title', 'kind', 'detail']) &&
    graph.nodes.every((node) =>
      ['input', 'read', 'agent', 'review', 'output'].includes(node.kind),
    ) &&
    rows(graph.edges, ['from', 'to']) &&
    rows(missions, [
      'id',
      'requestId',
      'sessionId',
      'title',
      'goal',
      'sceneId',
      'directory',
      'mode',
      'status',
      'createdAt',
      'updatedAt',
    ]) &&
    missions.every((mission) =>
      ['queued', 'starting', 'running', 'input', 'verify', 'error', 'cancelled', 'recovering'].includes(
        mission.status,
      ),
    ) &&
    missions.every(
      (mission) =>
        (mission.inputKind === undefined ||
          ['continuation', 'followup'].includes(mission.inputKind)) &&
        (mission.attempts === undefined ||
          (Array.isArray(mission.attempts) &&
            rows(mission.attempts, ['requestId', 'status', 'endedAt']))),
    ) &&
    missions.every(
      (mission) => mission.lastError === undefined || typeof mission.lastError === 'string',
    ) &&
    missions.every(
      (mission) =>
        mission.verification === undefined ||
        (isRecord(mission.verification) &&
          strings(mission.verification, ['status', 'checkedAt', 'summary']) &&
          ['pass', 'fail', 'error', 'skipped', 'unknown'].includes(mission.verification.status) &&
          Array.isArray(mission.verification.files) &&
          rows(mission.verification.files, ['path', 'status', 'message']) &&
          mission.verification.files.every((file) =>
            ['pass', 'fail', 'error', 'skipped', 'unknown'].includes(file.status),
          )),
    ) &&
    rows(notifications, ['id', 'kind', 'entityId', 'sceneId', 'event', 'title', 'detail', 'level', 'createdAt']) &&
    notifications.every(item => ['mission', 'task'].includes(item.kind) && ['info', 'success', 'warning', 'error'].includes(item.level) && typeof item.read === 'boolean' && (item.sessionId === undefined || typeof item.sessionId === 'string')) &&
    rows(operations.customers, ['id', 'name', 'source', 'stage', 'tier', 'note', 'createdAt', 'updatedAt']) &&
    operations.customers.every(customer => ['lead', 'contacted', 'confirming', 'active', 'repeat', 'paused', 'lost'].includes(customer.stage) && ['normal', 'important', 'watch'].includes(customer.tier)) &&
    rows(operations.deliveries, ['id', 'customerId', 'title', 'kind', 'month', 'status', 'dueAt', 'acceptance', 'quadrant', 'priorityReason', 'owner', 'priorityUpdatedAt', 'createdAt', 'updatedAt']) &&
    operations.deliveries.every(delivery => ['paid', 'help'].includes(delivery.kind) && ['clarify', 'confirmed', 'doing', 'waiting', 'review', 'delivered', 'settled', 'complete', 'cancelled'].includes(delivery.status) && ['unassessed', 'plan', 'fire', 'delegate', 'drop'].includes(delivery.quadrant) && Number.isSafeInteger(delivery.expectedAmountMinor) && delivery.expectedAmountMinor >= 0 && Number.isSafeInteger(delivery.effortPoints) && delivery.effortPoints >= 0 && typeof delivery.blocked === 'boolean' && Array.isArray(delivery.priorityHistory) && delivery.priorityHistory.every(change => isRecord(change) && strings(change, ['from', 'to', 'reason', 'changedAt']) && ['unassessed', 'plan', 'fire', 'delegate', 'drop'].includes(change.from) && ['unassessed', 'plan', 'fire', 'delegate', 'drop'].includes(change.to))) &&
    rows(operations.messages, ['id', 'channel', 'customerId', 'sender', 'summary', 'intent', 'risk', 'state', 'draft', 'receivedAt']) &&
    operations.messages.every(message => ['wechat', 'qq', 'douyin', 'other'].includes(message.channel) && ['L1', 'L2', 'L3', 'L4'].includes(message.risk) && ['pending', 'drafted', 'handled', 'ignored'].includes(message.state) && typeof message.isGroup === 'boolean') &&
    rows(operations.payments, ['id', 'customerId', 'channel', 'currency', 'status', 'memo', 'paidAt', 'createdAt']) &&
    operations.payments.every(payment => ['wechat', 'alipay', 'bank', 'cash', 'other'].includes(payment.channel) && payment.currency === 'CNY' && ['pending', 'unmatched', 'partial', 'matched', 'reconciled', 'reversed'].includes(payment.status) && Number.isSafeInteger(payment.amountMinor) && payment.amountMinor > 0) &&
    rows(operations.allocations, ['id', 'transactionId', 'deliveryId', 'createdAt']) &&
    operations.allocations.every(allocation => Number.isSafeInteger(allocation.amountMinor) && allocation.amountMinor > 0) &&
    operations.deliveries.every(delivery => !delivery.customerId || operations.customers.some(customer => customer.id === delivery.customerId)) &&
    operations.messages.every(message => !message.customerId || operations.customers.some(customer => customer.id === message.customerId)) &&
    operations.payments.every(payment => !payment.customerId || operations.customers.some(customer => customer.id === payment.customerId)) &&
    operations.allocations.every(allocation => operations.payments.some(payment => payment.id === allocation.transactionId) && operations.deliveries.some(delivery => delivery.id === allocation.deliveryId)) &&
    operations.payments.every(payment => operations.allocations.filter(allocation => allocation.transactionId === payment.id).reduce((sum, allocation) => sum + allocation.amountMinor, 0) <= payment.amountMinor) &&
    [scenes, documents, learning, tasks, reviews, graph.nodes, missions, notifications, operations.customers, operations.deliveries, operations.messages, operations.payments, operations.allocations].every(uniqueIds)

  if (!valid) {
    throw new Error('工作台数据字段损坏。原数据已保留，请从数据目录备份恢复。')
  }

  // 顺带校验命令图无环；无效图会抛错，阻止脏数据进入界面。
  topologicalOrder(graph)

  const oldRoot = data.portableRoot as string
  const sourceLayout = data.layoutVersion ?? 1
  const targetLayout = layoutVersion ?? sourceLayout
  const sceneId = data.sceneId as string
  const replacePrefix = (path: string, from: string, to: string) => {
    const lower = path.toLowerCase()
    const prefix = from.toLowerCase()
    return lower === prefix || lower.startsWith(`${prefix}\\`)
      ? to + path.slice(from.length)
      : undefined
  }
  const sourceRoots = workspaceRoots(oldRoot, sourceLayout)
  const targetRoots = workspaceRoots(root, targetLayout)
  const rebase = (path: string) => {
    for (const key of ['workspace', 'scenes', 'projects'] as const) {
      const mapped = replacePrefix(path, sourceRoots[key], targetRoots[key])
      if (mapped !== undefined) return mapped
    }
    return oldRoot && path.toLowerCase().startsWith(`${oldRoot}\\`.toLowerCase())
      ? root + path.slice(oldRoot.length)
      : path
  }

  const restored: AppData = {
    ...initialData(root, targetLayout),
    ...data,
    portableRoot: root,
    layoutVersion: targetLayout,
    programWorkspace: data.programWorkspace ? { ...data.programWorkspace, directory: rebase(data.programWorkspace.directory), workspaceId: oldRoot === root ? data.programWorkspace.workspaceId : undefined, canonicalDirectory: oldRoot === root ? data.programWorkspace.canonicalDirectory : undefined } : undefined,
    workReports: data.workReports ? { ...data.workReports, records: data.workReports.records.map(record => ({ ...record, directory: rebase(record.directory) })) } : undefined,
    notifications: notifications.slice(0, 200),
    closeBehavior:
      data.closeBehavior === 'tray' || data.closeBehavior === 'quit' || data.closeBehavior === 'ask'
        ? data.closeBehavior
        : 'ask',
    navigationOrder: normalizeNavigationOrder(data.navigationOrder),
    sceneId: scenes.some((scene) => scene.id === sceneId) ? sceneId : scenes[0].id,
    scenes: scenes.map((scene) => ({
      ...scene,
      directory: rebase(scene.directory),
    })),
    documents: documents.map((doc) => ({
      ...doc,
      exportedPath: doc.exportedPath ? rebase(doc.exportedPath) : undefined,
      sourceRoot: doc.sourceRoot ? rebase(doc.sourceRoot) : undefined,
    })),
    documentDirectories: Object.fromEntries(Object.entries((data.documentDirectories || {}) as Record<string, string>).map(([id, directory]) => [id, rebase(directory)])),
    learning: learning.map((item) => ({
      ...item,
      directory: item.directory ? rebase(item.directory) : undefined,
      exportedPath: item.exportedPath ? rebase(item.exportedPath) : undefined,
    })),
    explorations: data.explorations.map(item => ({ ...item, directory: rebase(item.directory) })),
    missions: missions.map((mission) => ({
      ...mission,
      directory: rebase(mission.directory),
      verification: mission.verification
        ? {
            ...mission.verification,
            files: mission.verification.files.map((file) => ({
              ...file,
              path: rebase(file.path),
            })),
          }
        : undefined,
    })),
  } as AppData
  return withMissionIdentities({ ...restored, missions: [] }, restored)
}

/** Kahn 拓扑排序；用于命令图生成任务顺序。 */
export function topologicalOrder(graph: Graph): GraphNode[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  if (nodes.size !== graph.nodes.length) throw new Error('节点 ID 重复')

  const counts = new Map(graph.nodes.map((node) => [node.id, 0]))
  for (const edge of graph.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
      throw new Error('连线引用了不存在的节点')
    }
    counts.set(edge.to, counts.get(edge.to)! + 1)
  }

  const ready = graph.nodes.filter((node) => counts.get(node.id) === 0)
  const ordered: GraphNode[] = []
  while (ready.length) {
    const node = ready.shift()!
    ordered.push(node)
    for (const edge of graph.edges.filter((item) => item.from === node.id)) {
      const count = counts.get(edge.to)! - 1
      counts.set(edge.to, count)
      if (count === 0) ready.push(nodes.get(edge.to)!)
    }
  }

  if (ordered.length !== graph.nodes.length) {
    throw new Error('依赖形成循环，请移除一条循环连线')
  }
  return ordered
}

/** 把文档标题收成可落盘的 Windows 文件名片段。 */
export function fileName(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 100)
  return cleaned || '未命名文档'
}

export function learningMarkdown(item: Learning): string {
  const notes = item.notes
    .map((note) => `### ${note.timestamp || '随记'}\n\n${note.body}`)
    .join('\n\n')
  return `# ${item.title}\n\n来源 ${item.url}\n\n## 学习笔记\n\n${notes}\n\n## 总结\n\n${item.summary}\n`
}

export const pageLabels: Record<Page, string> = {
  home: '家',
  neural: '指令台',
  chat: 'DSH引擎',
  operations: '经营台',
  learning: 'B站助理',
  exploration: '前沿探索',
  'self-iteration': '自我研发',
  documents: '文档工坊',
  blender: 'Blender工作台',
  drawing: '绘图工作台',
  knowledge: '知识空间',
  tasks: '任务中心',
  review: '复盘与进化',
  settings: '设置',
}
