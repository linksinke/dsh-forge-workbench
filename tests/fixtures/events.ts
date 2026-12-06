import type { WireEvent } from '../../src/features/chat/conversation.ts'

export const TEST_TIMES = Object.freeze({
  baseline: '2026-12-03T00:00:00.000Z',
  report: '2026-12-04T10:00:00.000Z',
})

export function wireEvent(
  type: string,
  seq: number,
  data: Record<string, unknown> = {},
  at: string | number = TEST_TIMES.baseline,
  surfaceOp?: unknown,
): WireEvent {
  return { type, seq, time: typeof at === 'number' ? at : Date.parse(at), data, surfaceOp }
}

export function eventRecord(type: string, seq: number, data: Record<string, unknown> = {}, at: string | number = TEST_TIMES.baseline) {
  return { event: wireEvent(type, seq, data, at) }
}
