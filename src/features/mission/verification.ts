import type { WireEvent } from '../chat/conversation.ts'
import type { Mission } from '../../model/index.ts'

export type VerificationStatus = 'pass' | 'fail' | 'error' | 'skipped' | 'unknown'
export interface ArtifactCheck { path: string; status: VerificationStatus; message: string; expectedSha256?: string; actualSha256?: string; callSeq?: number }
export interface Verification { status: VerificationStatus; checkedAt: string; summary: string; sourceEndSeq?: number; files: ArtifactCheck[] }
export interface WriteCandidate { path: string; content: string; callSeq: number }
export interface ArtifactPlan { candidates: WriteCandidate[]; sourceEndSeq?: number; reason?: string }

export function artifactPlan(mission: Mission, records: { event: WireEvent }[], complete: boolean): ArtifactPlan {
  const events = records.map(record => record.event).sort((a, b) => a.seq - b.seq)
  const entered = events.find(event => event.type === 'user/message' && (event.data.source as { rpcId?: string } | undefined)?.rpcId === mission.requestId)
  const start = entered && events.filter(event => event.type === 'turn/start' && event.seq < entered.seq).at(-1)
  const end = start && events.find(event => event.type === 'turn/end' && event.seq > start.seq && event.data.turn === start.data.turn)
  if (!entered || !start || !end || !complete) return { candidates: [], reason: '本次请求的完整回合证据尚未取得' }
  const writes = new Map<string, WriteCandidate>()
  const calls = events.filter(event => event.seq > entered.seq && event.seq < end.seq && event.type === 'tool/call')
  let uncertain = false
  for (const call of calls) {
    if (!['write', 'edit', 'apply_patch', 'bash', 'run_code'].includes(String(call.data.name))) continue
    if (call.data.name !== 'write') { uncertain = true; continue }
    try {
      const args = JSON.parse(String(call.data.arguments)) as { file_path?: unknown; content?: unknown }
      if (typeof args.file_path !== 'string' || typeof args.content !== 'string') { uncertain = true; continue }
      const result = events.find(event => event.type === 'tool/result' && event.seq > call.seq && event.seq < end.seq && (event.data.message as { toolCallId?: unknown } | undefined)?.toolCallId === call.data.callId)
      const message = result?.data.message as { isError?: boolean } | undefined
      if (!result || message?.isError) { uncertain = true; continue }
      const key = args.file_path.replaceAll('\\', '/').toLowerCase()
      writes.set(key, { path: args.file_path, content: args.content, callSeq: call.seq })
    } catch { uncertain = true }
  }
  return { candidates: [...writes.values()], sourceEndSeq: end.seq, reason: uncertain ? '包含其他文件操作或未成功的调用，当前核验仅覆盖已成功的 write 文件' : undefined }
}

export function summarizeChecks(files: ArtifactCheck[], plan: ArtifactPlan): Pick<Verification, 'status' | 'summary'> {
  if (files.some(file => file.status === 'error')) return { status: 'error', summary: '部分文件无法读取，请查看核验记录' }
  if (files.some(file => file.status === 'fail')) return { status: 'fail', summary: '文件缺失或当前内容与本次写入不一致' }
  if (plan.reason || files.some(file => file.status === 'unknown')) return { status: 'unknown', summary: plan.reason || '部分产物缺少可核验依据' }
  if (!files.length) return { status: 'skipped', summary: '本回合没有可核验的 write 文件' }
  return { status: 'pass', summary: `${files.length} 个文件的内容与本次 write 记录一致` }
}
