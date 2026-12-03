import type { Mission } from '../../model/index.ts'
import { missionPrompt } from './missions.ts'

export function resumeMission(mission: Mission, continuation: unknown, requestId: string, timestamp: string): Mission {
  if (!['error', 'cancelled'].includes(mission.status)) return mission
  if (mission.status === 'error' && typeof continuation !== 'number') {
    throw new Error('官方引擎当前未提供可续接的失败回合，请进入对应会话检查错误并补充处理指令。')
  }
  return {
    ...mission, requestId, status: 'queued', updatedAt: timestamp,
    inputKind: mission.status === 'error' ? 'continuation' : 'followup',
    attempts: [...(mission.attempts || []), { requestId: mission.requestId, status: mission.status, endedAt: timestamp, lastError: mission.lastError, verification: mission.verification }],
    lastError: undefined, verification: undefined,
  }
}

export function missionContent(mission: Mission): { type: 'text'; text: string }[] {
  if (mission.inputKind === 'continuation') return []
  if (mission.inputKind === 'followup') return [{ type: 'text', text: `继续完成此前暂停的目标。先检查已有文件和执行记录，再推进剩余工作。\n\n${mission.goal}` }]
  return [{ type: 'text', text: missionPrompt(mission) }]
}
