import type { AppData, Mission, Task, WorkNotification } from '../../model/index.ts'
import { centerOf } from '../mission/agent-center.ts'
import { reportRule, reportsToConsole } from '../mission/report-routing.ts'

type Message = Pick<WorkNotification, 'event' | 'title' | 'detail' | 'level'>
const LIMIT = 200

function missionMessage(mission: Mission): Message {
  switch (mission.status) {
    case 'queued':
    case 'starting': return { event: 'scheduled', title: '目标已调度', detail: '已加入执行队列，正在准备引擎会话。', level: 'info' }
    case 'running': return { event: 'running', title: '目标开始执行', detail: '引擎正在推进该目标。', level: 'info' }
    case 'input': return { event: 'input', title: '目标需要处理', detail: '引擎正在等待输入或交互，请进入目标现场查看。', level: 'warning' }
    case 'recovering': return { event: 'recovering', title: '目标等待恢复', detail: mission.lastError || '工作台正在核对会话状态与输入是否已被接收。', level: 'warning' }
    case 'error': return { event: 'failed', title: '目标执行失败', detail: mission.lastError || '本轮执行异常结束，请查看会话与错误记录。', level: 'error' }
    case 'cancelled': return { event: 'stopped', title: '目标已停止', detail: '本轮执行已停止。', level: 'info' }
    case 'verify': {
      const status = mission.verification?.status
      if (status === 'pass') return { event: 'verified', title: '目标产物已核验', detail: mission.verification!.summary, level: 'success' }
      if (status === 'fail' || status === 'error') return { event: 'verification-failed', title: status === 'fail' ? '目标产物核验未通过' : '目标产物核验异常', detail: mission.verification!.summary, level: 'error' }
      return { event: 'ended', title: '目标执行已结束', detail: mission.verification?.summary || '执行回合已结束，产物等待核验。', level: 'warning' }
    }
  }
}

function taskMessage(task: Task, existed: boolean): Message {
  if (task.status === 'done') return { event: 'done', title: '任务已完成', detail: '任务状态已更新为完成。', level: 'success' }
  if (task.status === 'doing') return { event: 'doing', title: '任务开始推进', detail: '任务状态已更新为进行中。', level: 'info' }
  return { event: 'todo', title: existed ? '任务回到待办' : '新增待办任务', detail: '等待后续安排与执行。', level: 'info' }
}

/** 与工作状态在同一次更新中生成，避免 UI effect 丢失中间调度状态。 */
export function withWorkNotifications(previous: AppData, next: AppData, time = new Date().toISOString()): AppData {
  const notifications = next.notifications
  const existing = new Set(notifications.map(item => item.id))
  const additions: WorkNotification[] = []
  const missions = new Map(previous.missions.map(item => [item.id, item]))
  const tasks = new Map(previous.tasks.map(item => [item.id, item]))
  const add = (id: string, kind: WorkNotification['kind'], item: Mission | Task, message: Message) => {
    if (existing.has(id)) return
    existing.add(id)
    additions.push({ ...message, id, kind, entityId: item.id, sceneId: item.sceneId, detail: `${item.title}\n${message.detail}`, createdAt: time, read: false })
  }
  for (const item of next.missions) {
    const before = missions.get(item.id)
    const message = missionMessage(item)
    if (reportRule(centerOf(next), item.sessionId).since && !reportsToConsole(centerOf(next), { id: '', sessionId: item.sessionId, kind: ({ input: 'waiting', recovering: 'waiting', failed: 'failed', 'verification-failed': 'failed', verified: 'verified', ended: 'ended', stopped: 'cancelled' } as Record<string, string>)[message.event] || 'progress', summary: message.detail, createdAt: time, source: 'mission' })) continue
    if (before?.requestId === item.requestId && missionMessage(before).event === message.event) continue
    add(JSON.stringify(['mission', item.id, item.requestId, message.event]), 'mission', item, message)
  }
  for (const item of next.tasks) {
    const before = tasks.get(item.id)
    if (before?.status === item.status) continue
    const message = taskMessage(item, Boolean(before))
    add(JSON.stringify(['task', item.id, item.updatedAt, message.event]), 'task', item, message)
  }
  if (!additions.length && notifications.length <= LIMIT) return next
  return { ...next, notifications: [...additions.reverse(), ...notifications].slice(0, LIMIT) }
}

export function readNotification(data: AppData, id?: string): AppData {
  return { ...data, notifications: data.notifications.map(item => (!id || item.id === id) && !item.read ? { ...item, read: true } : item) }
}
