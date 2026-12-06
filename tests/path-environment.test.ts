import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { frontendPathEnvironment, relativeLayoutPath, workspaceRoots } from '../src/config/path-environment.ts'
import layoutContract from '../integrations/portable-layout.json' with { type: 'json' }
import { TEST_PATHS, v1Path, v2Path } from './variable.ts'

function publicEnvironment() {
  return Object.fromEntries(readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
    .map(line => {
      const separator = line.indexOf('=')
      return [line.slice(0, separator), line.slice(separator + 1)]
    }))
}

test('前端环境只选择布局合同逻辑键，不重复定义 app/data/work 路径', () => {
  const env = publicEnvironment()
  for (const variable of ['VITE_DSH_WORKSPACE_PATH_KEY', 'VITE_DSH_SCENES_PATH_KEY', 'VITE_DSH_PROJECTS_PATH_KEY']) {
    assert.ok(env[variable] in layoutContract.paths)
  }
  assert.equal(relativeLayoutPath(1, 'workspace'), layoutContract.paths.workspace[0].replaceAll('/', '\\'))
  assert.equal(relativeLayoutPath(2, 'workspace'), layoutContract.paths.workspace[1].replaceAll('/', '\\'))
  assert.equal(frontendPathEnvironment.previewRoot, 'X:\\__dsh_forge_preview__')
})

test('源码与 tests/variable.ts 对 v1/v2 工作区解析一致', () => {
  assert.equal(workspaceRoots(TEST_PATHS.root, 1).workspace, v1Path.program())
  assert.equal(workspaceRoots(TEST_PATHS.root, 2).workspace, v2Path.program())
  assert.equal(workspaceRoots(TEST_PATHS.root, 1).scenes + '\\daily', v1Path.scene('daily'))
  assert.equal(workspaceRoots(TEST_PATHS.root, 2).scenes + '\\daily', v2Path.scene('daily'))
})
