import layoutContract from '../integrations/portable-layout.json' with { type: 'json' }
import { fileURLToPath } from 'node:url'

// 仅用于合成测试，禁止替换为开发机、用户目录或真实业务资料路径。
const root = 'X:\\__dsh_forge_tests__'
const externalRoot = 'Z:\\__dsh_forge_external__'

export function macPath(rootPath: string, ...parts: string[]) {
  return [rootPath.replace(/[\\/]+$/, ''), ...parts.map(part => part.replace(/^[\\/]+|[\\/]+$/g, ''))].filter(Boolean).join('/')
}

export function linuxPath(rootPath: string, ...parts: string[]) {
  return [rootPath.replace(/[\\/]+$/, ''), ...parts.map(part => part.replace(/^[\\/]+|[\\/]+$/g, ''))].filter(Boolean).join('/')
}

export function windowsPath(rootPath: string, ...parts: string[]) {
  return [rootPath.replace(/[\\/]+$/, ''), ...parts.map(part => part.replace(/^[\\/]+|[\\/]+$/g, ''))].filter(Boolean).join('\\')
}

export const TEST_PATHS = Object.freeze({
  root,
  spacedRoot: 'X:\\__dsh forge tests__',
  movedRoot: 'Y:\\__dsh_forge_tests__',
  secondMovedRoot: 'W:\\__dsh_forge_tests__',
  externalRoot,
  documentsRoot: windowsPath(externalRoot, 'documents'),
  courseRoot: windowsPath(externalRoot, 'course'),
  projectRoot: windowsPath(externalRoot, 'project'),
  researchRoot: windowsPath(externalRoot, 'research'),
  resourcesRoot: windowsPath(externalRoot, 'resources'),
  logsRoot: windowsPath(root, 'data', 'logs'),
  eventsRoot: windowsPath(root, 'data', 'events'),
})

export const TEST_FILES = Object.freeze({
  plan: '方案.md', note: '笔记.md', summary: '学习总结.md', report: '工作日报.md',
  database: 'workbench.sqlite', log: 'workbench.log', eventLog: 'events.jsonl', reportDirectory: '工作报告',
})

// 子进程测试使用当前测试进程的 Node，不依赖开发机或正式发行目录。
export const TEST_EXECUTABLES = Object.freeze({ node: process.execPath })

const releaseRoot = fileURLToPath(new URL('../../dsh-forge-workbench-build/release/', import.meta.url))
export const TEST_RUNTIME_PATHS = Object.freeze({
  releaseRoot,
  officialEnginePackage: windowsPath(releaseRoot, layoutContract.paths.engine[1], 'package.json'),
})

function contractPath(key: 'workspace' | 'scenes' | 'projects', version: 1 | 2) {
  return layoutContract.paths[key][version - 1].replaceAll('/', '\\')
}

export const v1Path = Object.freeze({
  program: (rootPath = TEST_PATHS.root, ...parts: string[]) => windowsPath(rootPath, contractPath('workspace', 1), ...parts),
  scene: (sceneId: string, rootPath = TEST_PATHS.root, ...parts: string[]) => windowsPath(rootPath, contractPath('scenes', 1), sceneId, ...parts),
  project: (rootPath = TEST_PATHS.root, ...parts: string[]) => windowsPath(rootPath, contractPath('projects', 1), ...parts),
})

export const v2Path = Object.freeze({
  program: (rootPath = TEST_PATHS.root, ...parts: string[]) => windowsPath(rootPath, contractPath('workspace', 2), ...parts),
  scene: (sceneId: string, rootPath = TEST_PATHS.root, ...parts: string[]) => windowsPath(rootPath, contractPath('scenes', 2), sceneId, ...parts),
  project: (rootPath = TEST_PATHS.root, ...parts: string[]) => windowsPath(rootPath, contractPath('projects', 2), ...parts),
})
