import layoutContract from '../../integrations/portable-layout.json' with { type: 'json' }

export type LayoutVersion = 1 | 2
export type WorkspacePathRole = 'workspace' | 'scenes' | 'projects'

type ContractPathKey = keyof typeof layoutContract.paths
type FrontendPathEnv = Partial<Record<
  | 'VITE_DSH_PREVIEW_ROOT'
  | 'VITE_DSH_WORKSPACE_PATH_KEY'
  | 'VITE_DSH_SCENES_PATH_KEY'
  | 'VITE_DSH_PROJECTS_PATH_KEY'
  | 'VITE_DSH_LEGACY_PROJECT_NAMESPACE',
  string
>>

const sourceEnv = ((import.meta as ImportMeta & { readonly env?: FrontendPathEnv }).env ?? {}) as FrontendPathEnv

function cleanSegment(value: string | undefined, fallback: string) {
  const normalized = (value || fallback).trim().replace(/^[\\/]+|[\\/]+$/g, '')
  if (!normalized || normalized.split(/[\\/]/).includes('..')) throw new Error('前端路径环境配置无效')
  return normalized
}

function contractKey(value: string | undefined, fallback: ContractPathKey): ContractPathKey {
  const key = (value || fallback).trim() as ContractPathKey
  const paths = layoutContract.paths[key]
  if (!Array.isArray(paths) || paths.length !== 2) throw new Error(`前端路径逻辑键无效：${key}`)
  return key
}

export const frontendPathEnvironment = Object.freeze({
  previewRoot: cleanSegment(sourceEnv.VITE_DSH_PREVIEW_ROOT, 'X:\\__dsh_forge_preview__'),
  pathKeys: Object.freeze({
    workspace: contractKey(sourceEnv.VITE_DSH_WORKSPACE_PATH_KEY, 'workspace'),
    scenes: contractKey(sourceEnv.VITE_DSH_SCENES_PATH_KEY, 'scenes'),
    projects: contractKey(sourceEnv.VITE_DSH_PROJECTS_PATH_KEY, 'projects'),
  }),
  legacyProjectNamespace: cleanSegment(sourceEnv.VITE_DSH_LEGACY_PROJECT_NAMESPACE, '研发线'),
})

export function windowsPath(root: string, ...parts: string[]) {
  return [root.replace(/[\\/]+$/, ''), ...parts.map(part => part.replace(/^[\\/]+|[\\/]+$/g, ''))]
    .filter(Boolean)
    .join('\\')
}

export function relativeLayoutPath(version: LayoutVersion, role: WorkspacePathRole) {
  const configured = layoutContract.paths[frontendPathEnvironment.pathKeys[role]][version - 1]
  return configured.replaceAll('/', '\\')
}

export function workspaceRoots(root: string, version: LayoutVersion) {
  const projects = windowsPath(root, relativeLayoutPath(version, 'projects'))
  return {
    workspace: windowsPath(root, relativeLayoutPath(version, 'workspace')),
    scenes: windowsPath(root, relativeLayoutPath(version, 'scenes')),
    projects: version === 2
      ? windowsPath(projects, frontendPathEnvironment.legacyProjectNamespace)
      : projects,
  }
}
