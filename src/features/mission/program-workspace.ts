import type { AppData } from '../../model/index.ts'
import { workspaceRoots } from '../../config/path-environment.ts'

export interface ProgramWorkspace { directory: string; workspaceId?: string; canonicalDirectory?: string }
export function defaultProgramDirectory(data: Pick<AppData, 'portableRoot' | 'layoutVersion'>) {
  return workspaceRoots(data.portableRoot, data.layoutVersion ?? 1).workspace
}
export function programDirectory(data: Pick<AppData, 'portableRoot' | 'programWorkspace' | 'layoutVersion'>) {
  return data.programWorkspace?.directory || defaultProgramDirectory(data)
}
export function validateProgramWorkspace(value: unknown): ProgramWorkspace | undefined {
  if (value === undefined) return undefined
  const v = value as ProgramWorkspace
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.directory !== 'string' || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(v.directory) || v.directory.split(/[\\/]/).includes('..') || [v.workspaceId, v.canonicalDirectory].some(x => x !== undefined && typeof x !== 'string')) throw new Error('程序工作区配置损坏，原数据已保留')
  return v
}
