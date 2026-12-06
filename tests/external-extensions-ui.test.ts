import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'vite'
import type { ExtensionInspection, ExtensionSnapshot, ExtensionVersionView } from '../src/features/system/extension-manager.ts'
import { TEST_PATHS } from './variable.ts'

const root = TEST_PATHS.root.replaceAll('\\', '/') + '/extensions-fixture'
const makeVersion = (patch: Partial<ExtensionVersionView> = {}): ExtensionVersionView => ({ id: 'custom-review', revision: 'revision-1', kind: 'plugin', name: '合成审稿扩展', version: '1.0.0', sha256: 'a'.repeat(64), sourceDirectory: root + '/sources/review', packageDirectory: root + '/installed/review/1', createdAt: '2026-12-06T13:00:00Z', dependencyState: 'locked', installed: true, selected: false, pendingRestart: false, ...patch })
const snapshot = (): ExtensionSnapshot => ({ roots: { sources: root + '/sources', installed: root + '/installed', upgrades: root + '/upgrades', state: root + '/state' }, versions: [], candidates: [], pendingOperations: [], runtimeAvailable: false, conflicts: [], mcp: [], factory: [] })
type Fixture = { library: (data: ExtensionSnapshot, selected: string, busy?: boolean) => string; badges: (value: ExtensionVersionView) => string; importer: (data: object) => string; engine: (running: boolean) => string }
let loadingFixture: Promise<Fixture> | undefined
function fixture() {
  return loadingFixture ||= (async () => {
    const entry = '\0external-extensions-ui-fixture'
    const result = await build({ configFile: false, logLevel: 'silent', resolve: { alias: { '@': resolve('src') } }, ssr: { noExternal: true }, plugins: [{ name: 'external-extensions-ui-host', enforce: 'pre', resolveId(id) {
      const normalized = id.replaceAll('\\', '/')
      if (id === 'external-extensions-ui-fixture' || id === resolve('external-extensions-ui-fixture')) return entry
      if (id === '@/lib/native' || /\/src\/lib\/native(?:\.ts)?$/.test(normalized)) return '\0external-extensions-native'
      if (id.endsWith('extension-manager-client') || normalized.endsWith('/extension-manager-client.ts')) return '\0external-extensions-service'
    }, load(id) {
      if (id === '\0external-extensions-native') return 'export const native=true;export async function call(){throw Error("synthetic host only")};export const rpc=call'
      if (id === '\0external-extensions-service') return 'export const extensionManager={}'
      if (id === entry) return `import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {ExtensionLibrary,ExtensionVersionBadges,ExtensionImportPanel} from ${JSON.stringify(resolve('src/features/system/ExternalExtensions.tsx').replaceAll('\\', '/'))};import {EngineExtensions} from ${JSON.stringify(resolve('src/features/system/EngineExtensions.tsx').replaceAll('\\', '/'))};const noop=()=>{};export function library(snapshot,selected,busy=false){return renderToStaticMarkup(React.createElement(ExtensionLibrary,{snapshot,selected,busy,onSelect:noop,actions:{install:noop,activate:noop,enable:noop,open:noop,candidate:noop}}))};export function badges(version){return renderToStaticMarkup(React.createElement(ExtensionVersionBadges,{version}))};export function importer(value){return renderToStaticMarkup(React.createElement(ExtensionImportPanel,{kind:'plugin',directory:'',note:'',error:'',inspecting:false,busy:false,available:true,onKind:noop,onDirectory:noop,onNote:noop,onCheck:noop,onImport:noop,...value}))};export function engine(running){return renderToStaticMarkup(React.createElement(EngineExtensions,{running,report:noop}))}`
    } }], build: { ssr: 'external-extensions-ui-fixture', write: false, minify: false, rolldownOptions: { external: /^(react|react-dom)(\/|$)/, output: { format: 'cjs', codeSplitting: false } } } })
    const chunk = (Array.isArray(result) ? result[0] : result).output.find(item => item.type === 'chunk')!
    const module = { exports: {} as Fixture }
    new Function('require', 'module', 'exports', chunk.code)(createRequire(resolve('package.json')), module, module.exports)
    return module.exports
  })()
}

test('版本安装、选择、实际运行、待重启与冲突可以同时展示，不把配置选择冒充生效', async () => {
  const render = await fixture()
  const html = render.badges(makeVersion({ selected: true, runtimeActive: true, pendingRestart: true, conflict: '同名注册冲突', enabled: true }))
  for (const text of ['已安装', '当前选择', '当前运行', '待重启', '冲突', '已启用']) assert.ok(html.includes(text), text)
  const unknown = render.badges(makeVersion({ selected: true, runtimeActive: undefined }))
  assert.match(unknown, /运行待核验/)
  assert.ok(!unknown.includes('当前运行'))
  assert.match(render.badges(makeVersion({ installed: false, selected: false })), /候选/)
})

test('版本列表保留同版本号不同修订，旧运行版本与新选择可区分，并提供源码候选和回滚', async () => {
  const render = await fixture()
  const data = snapshot()
  data.versions = [makeVersion({ runtimeActive: true }), makeVersion({ revision: 'revision-2', version: '2.0.0', createdAt: '2026-12-06T14:00:00Z', selected: true, pendingRestart: true, enabled: false }), makeVersion({ revision: 'revision-3', version: '2.0.0', installed: false, createdAt: '2026-12-06T15:00:00Z' })]
  data.candidates = [{ id: 'custom-review', requestId: 'candidate-one', baseRevision: 'revision-2', version: '2.1.0', directory: root + '/upgrades/custom-review', createdAt: '2026-12-06T16:00:00Z', note: '改进审稿结构' }]
  const html = render.library(data, 'custom-review')
  assert.equal((html.match(/class="extension-version-card"/g) || []).length, 3)
  for (const text of ['当前运行', '当前选择', '待重启', '候选', '回滚到此版本', '安装此版本', '创建升级候选', '源码目录', '版本包目录', '改进审稿结构', '打开目录']) assert.ok(html.includes(text), text)
  assert.match(html, /role="switch" aria-checked="false"/)
  const busy = render.library(data, 'custom-review', true)
  assert.match(busy, /disabled=""[^>]*>安装此版本/)
  assert.match(busy, /disabled=""[^>]*>回滚到此版本/)
})

test('有冲突的版本不能安装或激活，长名称路径保留可读目录入口，未知包有明确空态', async () => {
  const render = await fixture()
  const data = snapshot()
  data.versions = [makeVersion({ installed: false, conflict: '来源摘要不一致，需重新核对' })]
  const html = render.library(data, 'custom-review')
  assert.match(html, /来源摘要不一致/)
  assert.match(html, /disabled=""[^>]*>安装此版本/)
  assert.ok(html.includes(`title="${data.versions[0].sourceDirectory}"`))
  const none = render.library(snapshot(), '')
  assert.match(none, /导入你的第一个扩展/)
  assert.match(none, /选择一个扩展/)
})

test('结果未确认时保留原版本并暂停重复安装切换，仍可查看源码和候选', async () => {
  const render = await fixture()
  const data = snapshot()
  data.versions = [makeVersion({ installed: false })]
  data.pendingOperations = [{ requestId: 'pending-install', id: 'custom-review', revision: 'revision-1', operation: 'install', profile: 'synthetic', outcome: 'uncertain' }]
  const html = render.library(data, 'custom-review')
  assert.match(html, /操作待核对回执/)
  assert.match(html, /disabled=""[^>]*>安装此版本/)
  assert.match(html, /源码目录/)
  assert.match(html, /创建升级候选/)
})

test('目录检查与导入分开，未检查不能提交；独立Skill检查结果保留许可证依赖信息且不展示秘密字段', async () => {
  const render = await fixture()
  let html = render.importer({ directory: root + '/source' })
  assert.match(html, /disabled=""[^>]*>导入候选/)
  assert.match(html, /disabled=""[^>]*>导入并安装/)
  const checked: ExtensionInspection = { id: 'review', kind: 'skill', name: '审稿方法', version: '1.0.0', rawSkill: true, license: 'MIT', dependencies: ['locked-dependency'], lockfiles: ['package-lock.json'], dependencyState: 'locked', sha256: 'a'.repeat(64), files: [], fileCount: 4, bytes: 3200, directory: root + '/source' }
  html = render.importer({ kind: 'skill', directory: checked.directory, inspection: { ...checked, env: { PRIVATE_TOKEN: 'never-render-this-secret' } } })
  for (const text of ['目录检查通过', '审稿方法', 'MIT', '4 个文件', 'locked-dependency', 'package-lock.json', '独立 SKILL.md 目录', '安装完成后仍需明确选择版本与启用状态']) assert.ok(html.includes(text), text)
  assert.ok(!/disabled=""[^>]*>导入候选/.test(html))
  assert.ok(!html.includes('never-render-this-secret'))
  assert.ok(!html.includes('PRIVATE_TOKEN'))
  const preview = render.importer({ kind: 'skill', directory: checked.directory, inspection: checked, available: false })
  assert.match(preview, /disabled=""[^>]*>导入并安装/)
  const failed = render.importer({ directory: checked.directory, error: '清单不完整，原目录未修改' })
  assert.match(failed, /role="alert"/)
  assert.match(failed, /清单不完整/)
  assert.match(failed, /disabled=""[^>]*>导入候选/)
})

test('引擎未连接仍保留本地版本库、本地MCP与官方配置入口，连接后原插件和会话方法仍在', async () => {
  const render = await fixture()
  const offline = render.engine(false)
  for (const text of ['我的扩展库', '从目录导入', '扩展版本库尚未连接', '本地 MCP 开关', '官方引擎运行清单', '等待官方引擎就绪', '报告与上报', '指令台']) assert.ok(offline.includes(text), text)
  assert.match(offline, /disabled=""[^>]*>.*?打开扩展配置/)
  const online = render.engine(true)
  for (const text of ['原生 Harness 插件', '会话 Skills 方法库', 'Skills 所属会话', '打开扩展配置', '刷新扩展与方法']) assert.ok(online.includes(text), text)
})
