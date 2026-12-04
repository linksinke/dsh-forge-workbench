import type { AppData } from '../../model/index.ts'

export interface ProgramWorkspace { directory: string; workspaceId?: string; canonicalDirectory?: string }
export function defaultProgramDirectory(data: Pick<AppData, 'portableRoot' | 'layoutVersion'>) {
  return `${data.portableRoot.replace(/[\\/]+$/, '')}\\${data.layoutVersion === 2 ? 'workspaces\\default' : '程序工作区'}`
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
