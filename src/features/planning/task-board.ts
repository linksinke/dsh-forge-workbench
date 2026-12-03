import type { Task, TaskPriority } from '../../model/index.ts'

export type TaskColumnWeights = [number, number, number]

export const defaultTaskColumnWeights: TaskColumnWeights = [1 / 3, 1 / 3, 1 / 3]
export const taskColumnMinWidth = 220

export function normalizeTaskColumnWeights(value: unknown): TaskColumnWeights {
  if (!Array.isArray(value) || value.length !== 3 || value.some(item => typeof item !== 'number' || !Number.isFinite(item) || item <= 0)) {
    return [...defaultTaskColumnWeights]
  }
  const total = value.reduce((sum, item) => sum + item, 0)
  return value.map(item => item / total) as TaskColumnWeights
}

export function resizeTaskColumnWidths(widths: readonly number[], divider: 0 | 1, delta: number, minimum = taskColumnMinWidth): TaskColumnWeights {
  if (widths.length !== 3 || widths.some(item => !Number.isFinite(item) || item <= 0)) return [...defaultTaskColumnWeights]
  const next = [...widths]
  const pair = widths[divider] + widths[divider + 1]
  const safeMinimum = Math.min(minimum, pair / 2)
  const left = Math.max(safeMinimum, Math.min(pair - safeMinimum, widths[divider] + delta))
  next[divider] = left
  next[divider + 1] = pair - left
  return normalizeTaskColumnWeights(next)
}

export function taskPriority(task: Pick<Task, 'priority'>): TaskPriority {
  return task.priority === 'urgent' ? 'urgent' : 'normal'
}
