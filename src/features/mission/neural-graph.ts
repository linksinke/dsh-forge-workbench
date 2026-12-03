import type { AppData, EngineStatus, Mission, Page } from '../../model/index.ts'
import { missionLabels } from './missions.ts'
import { centerOf, namedSession } from './agent-center.ts'

export interface NeuralSession {
  sessionId: string
  running: boolean
  cwd?: string
  parentSessionId?: string
  projections?: { values: Record<string, unknown> }
}

export type Kind = 'workspace' | 'scene' | 'mission' | 'session' | 'command' | 'document' | 'learning' | 'task' | 'review'
export type Activity = 'idle' | 'working' | 'failed' | 'waiting' | 'done'

export interface NeuralNode {
  id: string
  entityId: string
  title: string
  kind: Kind
  detail: string
  page?: Page
  color: string
  activity: Activity
  x: number
  y: number
}

export interface NeuralEdge {
  from: string
  to: string
  reason: string
  directed?: boolean
}

/** 显示预算先保留中枢/场景锚点，再按实际活动排序；不能让待办把场景挤出聚簇。 */
export function visibleNeuralGraph(graph: { nodes: NeuralNode[]; edges: NeuralEdge[] }, kind: Kind | 'all', selected = '', limit = 160) {
  const order = { working: 0, failed: 1, waiting: 2, idle: 3, done: 4 }
  const matching = graph.nodes.filter(node => node.kind === 'workspace' || node.kind === 'scene' || kind === 'all' || node.kind === kind)
    .sort((a, b) => {
      const rank = (node: NeuralNode) => node.kind === 'workspace' ? 0 : node.kind === 'scene' ? 1 : 2
      return rank(a) - rank(b) || order[a.activity] - order[b.activity]
    })
  const visible = matching.slice(0, limit)
  const selectedMatch = matching.find(item => item.id === selected)
  if (selectedMatch && !visible.some(item => item.id === selected)) {
    let replace = visible.length - 1
    while (replace >= 0 && (visible[replace].kind === 'workspace' || visible[replace].kind === 'scene')) replace--
    if (replace >= 0) visible.splice(replace, 1, selectedMatch)
  }
  const ids = new Set(visible.map(node => node.id))
  return { matching, visible, edges: graph.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)) }
}

export function activityLabel(node: Pick<NeuralNode, 'activity' | 'kind'>) {
  if (node.kind === 'workspace' && node.activity !== 'working') return node.activity === 'waiting' ? '启动中' : node.activity === 'failed' ? '连接异常' : '未启动'
  if (node.activity === 'working') return node.kind === 'workspace' ? '已启动' : node.kind === 'session' ? '运行中' : '执行中'
  if (node.activity === 'waiting') return '待处理'
  if (node.activity === 'done') return node.kind === 'mission' ? '已核验' : '已完成'
  return node.activity === 'failed' ? '异常' : ''
}

const FAIL_COLOR = '#ef5d6d'

export const categories: { kind: Kind; title: string; color: string }[] = [
  { kind: 'workspace', title: '中枢', color: '#7ce7ff' },
  { kind: 'scene', title: '场景', color: '#38e1ba' },
  { kind: 'mission', title: '目标', color: '#6ba5ff' },
  { kind: 'session', title: '会话', color: '#7eb6ff' },
  { kind: 'command', title: '命令', color: '#b07cff' },
  { kind: 'document', title: '文档', color: '#b8a6df' },
  { kind: 'learning', title: '学习', color: '#f1c877' },
  { kind: 'task', title: '任务', color: '#dca0a8' },
  { kind: 'review', title: '复盘', color: '#f081ca' },
]

const commandKindLabel: Record<string, string> = {
  input: '输入',
  read: '读取',
  agent: '执行',
  review: '复核',
  output: '产物',
}

const pathKey = (path: string) =>
  path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()

const categoryColor = (kind: Kind) =>
  categories.find((item) => item.kind === kind)!.color

/** 工作对象和命令节点共同组成大脑画布。 */
export function buildNeuralGraph(data: AppData, sessions: NeuralSession[], engine: Pick<EngineStatus, 'status' | 'connected'> = { status: 'stopped' }) {
  const nodes: NeuralNode[] = []
  const edges: NeuralEdge[] = []

  const add = (
    kind: Kind,
    entityId: string,
    title: string,
    detail: string,
    page?: Page,
    activity: Activity = 'idle',
  ) => {
    const failed = activity === 'failed'
    nodes.push({
      id: `${kind}:${entityId}`,
      entityId,
      title,
      detail,
      kind,
      page,
      color: failed ? FAIL_COLOR : categoryColor(kind),
      activity,
      x: 0,
      y: 0,
    })
  }

  const connect = (from: string, to: string, reason: string, directed = false) => {
    if (
      from !== to &&
      nodes.some((node) => node.id === from) &&
      nodes.some((node) => node.id === to) &&
      !edges.some((edge) => edge.from === from && edge.to === to && edge.reason === reason)
    ) {
      edges.push({ from, to, reason, directed })
    }
  }

  const missionActivity = ({ status, verification }: Mission): Activity => {
    if (status === 'verify') return verification?.status === 'pass' ? 'done' : verification && ['fail', 'error'].includes(verification.status) ? 'failed' : 'waiting'
    if (status === 'error') return 'failed'
    if (status === 'running') return 'working'
    if (['queued', 'starting', 'input', 'recovering'].includes(status)) return 'waiting'
    return 'idle'
  }

  const engineReady = engine.status === 'running' && engine.connected !== false
  add('workspace', 'root', centerOf(data).hubName, `${engineReady ? '引擎已启动' : engine.status === 'starting' ? '引擎启动中' : '引擎未连接'}\n${data.portableRoot}`, 'settings', engineReady ? 'working' : engine.status === 'starting' ? 'waiting' : engine.status === 'error' ? 'failed' : 'idle')

  data.scenes.forEach((scene) =>
    add('scene', scene.id, scene.title, `${scene.description}\n${scene.directory}`, 'settings'),
  )

  data.missions.forEach((mission) => {
    add(
      'mission',
      mission.id,
      mission.title,
      `${mission.taskCode || ''}\n${missionLabels[mission.status]}\n${mission.goal}\n${mission.directory}`,
      'home',
      missionActivity(mission),
    )
  })

  sessions.forEach((session) => {
    add(
      'session',
      session.sessionId,
      namedSession(data, session.sessionId, String(session.projections?.values.title || `会话 ${session.sessionId.slice(0, 8)}`)),
      `${session.running ? '运行中' : '已保存会话'}\n${session.cwd || '目录尚未返回'}\n${session.sessionId}`,
      undefined,
      session.running ? 'working' : 'idle',
    )
  })

  // 命令节点直接使用保存的 graph ID，编辑与关系展示共享数据。
  data.graph.nodes.forEach((node) => {
    const linkedTask = data.tasks.find(
      (task) => task.sceneId === data.sceneId && (task.commandId === node.id ||
        (!task.commandId && task.detail.startsWith('[命令图') && task.title === node.title)),
    )
    let activity: Activity = 'idle'
    if (linkedTask?.status === 'doing') activity = 'working'
    if (linkedTask?.status === 'todo') activity = 'waiting'
    if (linkedTask?.status === 'done') activity = 'done'

    const kindLabel = commandKindLabel[node.kind] || node.kind
    add(
      'command',
      node.id,
      node.title,
      `${kindLabel}节点\n${node.detail || '尚未填写节点说明'}`,
      'neural',
      activity,
    )
  })

  data.documents.forEach((document) =>
    add('document', document.id, document.title, document.body.slice(0, 1800), 'documents'),
  )
  data.learning.forEach((item) =>
    add(
      'learning',
      item.id,
      item.title,
      `${item.url}\n${item.summary}\n${item.notes.length} 条时间笔记`,
      'learning',
    ),
  )
  data.tasks.forEach((task) =>
    add(
      'task',
      task.id,
      task.title,
      `${({ todo: '待开始', doing: '进行中', done: '已完成' })[task.status]}\n${task.detail}`,
      'tasks',
      task.status === 'doing' ? 'working' : task.status === 'done' ? 'done' : 'waiting',
    ),
  )
  data.reviews.forEach((review) =>
    add(
      'review',
      review.id,
      review.title,
      `${review.evidence}\n${review.learned}\n${review.next}`,
      'review',
    ),
  )

  data.scenes.forEach(scene => connect('workspace:root', `scene:${scene.id}`, '当前工作台保存的工作场景'))
  sessions.forEach(session =>
    connect('workspace:root', `session:${session.sessionId}`, '官方会话由 DSH 中枢创建和托管'),
  )

  data.documents.forEach((item) =>
    connect(`scene:${item.sceneId}`, `document:${item.id}`, '文档保存的场景 ID'),
  )
  data.tasks.forEach((item) => {
    connect(`scene:${item.sceneId}`, `task:${item.id}`, '任务保存的场景 ID')
    if (item.commandId || item.detail.startsWith('[命令图')) {
      const command = data.graph.nodes.find((node) => item.commandId ? node.id === item.commandId : node.title === item.title)
      if (command) {
        connect(`command:${command.id}`, `task:${item.id}`, '由命令节点生成的待办任务')
      }
    }
  })
  data.missions.forEach((item) => {
    connect(`scene:${item.sceneId}`, `mission:${item.id}`, '目标保存的场景 ID')
    connect(`mission:${item.id}`, `session:${item.sessionId}`, '目标绑定的官方会话 ID')
    data.graph.nodes
      .filter(
        (node) =>
          node.title === item.title ||
          item.goal.includes(node.title) ||
          item.title.includes(node.title),
      )
      .forEach((node) =>
        connect(`command:${node.id}`, `mission:${item.id}`, '标题或目标文本匹配的候选关联'),
      )
  })
  data.graph.edges.forEach((edge) =>
    connect(`command:${edge.from}`, `command:${edge.to}`, '前置节点 → 后续节点', true),
  )
  sessions.forEach((session) => {
    if (session.parentSessionId) {
      connect(
        `session:${session.parentSessionId}`,
        `session:${session.sessionId}`,
        '官方 parentSessionId 父子会话',
      )
    }
    data.scenes
      .filter((scene) => session.cwd && pathKey(scene.directory) === pathKey(session.cwd))
      .forEach((scene) =>
        connect(`scene:${scene.id}`, `session:${session.sessionId}`, '官方会话 cwd 与场景目录一致'),
      )
  })
  data.documents.forEach((document) => {
    for (const match of document.body.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
      const target = match[1].split('|')[0].trim()
      const candidates = nodes.filter(
        (node) => node.entityId === target || node.title === target,
      )
      if (candidates.length === 1) {
        connect(`document:${document.id}`, candidates[0].id, `正文显式双链 [[${target}]]`)
      }
    }
    data.learning
      .filter((item) => item.url && document.body.includes(item.url))
      .forEach((item) =>
        connect(
          `learning:${item.id}`,
          `document:${document.id}`,
          '文档正文包含该学习资料的完整来源 URL',
        ),
      )
  })

  // 场景只有在实际关联的工作/会话执行时才点亮，不能因为连接着引擎就全亮。
  if (engineReady) for (const scene of nodes.filter(node => node.kind === 'scene')) {
    if (edges.some(edge => edge.from === scene.id && nodes.some(node => node.id === edge.to && node.activity === 'working'))) scene.activity = 'working'
    if(data.missions.some(m=>m.sceneId===scene.entityId&&data.agentCenter?.agents.some(a=>a.missionId===m.id&&sessions.some(s=>s.sessionId===a.sessionId&&s.running))))scene.activity='working'
  }
  return { nodes, edges }
}
