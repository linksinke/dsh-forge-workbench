import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'vite'
import { initialData } from '../src/model/index.ts'
import { createExplorationDraft, prepareExplorationRun } from '../src/features/exploration/exploration.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

test('探索左右工作区保留单个独立对话，复盘使用自身scope及已核验工作区', async () => {
  const entry = '\0exploration-review-fixture'
  const result = await build({ configFile: false, logLevel: 'silent', resolve: { alias: { '@': resolve('src') } },
    plugins: [{ name: 'exploration-review-host', enforce: 'pre', resolveId(id) {
      const name = id.replaceAll('\\', '/')
      if (id === 'exploration-review-fixture' || id === resolve('exploration-review-fixture')) return entry
      if (id === '@/lib/native' || /\/src\/lib\/native(?:\.ts)?$/.test(name) || id === '../../lib/native') return '\0research-test-native'
      if (id.endsWith('/chat/EngineChat') || id.endsWith('/chat/EngineChat.tsx')) return '\0research-test-chat'
    }, load(id) {
      if (id === '\0research-test-native') return 'export const native=false;export async function call(){throw Error("synthetic host only")};export const rpc=call'
      if (id === '\0research-test-chat') return 'import React from "react";export const EngineUiBlockedContext=React.createContext(false);export function EngineChat({scope,sessionId}){return React.createElement("div",{"data-test-scope":scope,"data-test-session":sessionId},"synthetic conversation")}'
      if (id === entry) return `import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {ExplorationPage} from ${JSON.stringify(resolve('src/features/exploration/ExplorationPage.tsx').replaceAll('\\', '/'))};import {ReviewWorkspace} from ${JSON.stringify(resolve('src/features/planning/ReviewWorkspace.tsx').replaceAll('\\', '/'))};import {WorkTrackingContext} from ${JSON.stringify(resolve('src/features/mission/WorkTracking.tsx').replaceAll('\\', '/'))};export function render(data,kind){const no=()=>{};const engine={status:'running',connected:true};const tracking={current:()=>data,persist:async()=>{},send:async()=>{}};const page=kind==='exploration'?React.createElement(ExplorationPage,{data,engine,persist:async()=>{},update:no,report:no,control:{busy:false,sessions:[],resume:async()=>{},recheck:async()=>{}},onSession:no,onBrain:no}):React.createElement(ReviewWorkspace,{data,engine,sessionId:'review-session',onSessionChange:no,report:no,records:'保留原复盘记录'});return renderToStaticMarkup(React.createElement(WorkTrackingContext.Provider,{value:tracking},page))}`
    } }], build: { ssr: 'exploration-review-fixture', write: false, minify: false, rolldownOptions: { external: /^(react|react-dom)(\/|$)/, output: { format: 'cjs', codeSplitting: false } } },
  })
  const chunk = (Array.isArray(result) ? result[0] : result).output.find(item => item.type === 'chunk')!
  const module = { exports: {} as { render: (data: ReturnType<typeof initialData>, kind: string) => string } }
  new Function('require', 'module', 'exports', chunk.code)(createRequire(resolve('package.json')), module, module.exports)
  let data = initialData(TEST_PATHS.root)
  let html = module.exports.render(data, 'exploration')
  assert.match(html, /aria-label="研究列表"/)
  assert.match(html, /aria-label="前沿探索AI对话"/)
  assert.match(html, /研究主控在这里/)
  assert.ok(!html.includes('data-test-session='), '草稿不创建虚构官方会话')
  const draft = createExplorationDraft({ id: 'research-layout', question: '研究技术前沿', scene: data.scenes[1], at: '2026-12-06T00:00:00Z' })
  data.explorations = [draft]
  data = prepareExplorationRun(data, draft.id, { mission: 'research-mission', session: 'research-session', request: 'research-request' }, draft.createdAt).data
  html = module.exports.render(data, 'exploration')
  assert.equal((html.match(/data-test-scope="exploration"/g) || []).length, 1)
  assert.match(html, /data-test-session="research-session"/)
  assert.match(html, /二次分析/)
  assert.ok(html.indexOf('class="exploration-main"') < html.indexOf('class="exploration-conversation"'))
  data.documentDirectories = { [data.sceneId]: TEST_PATHS.movedRoot }
  data.sceneSessions = [{ id: 'review-binding', root: data.portableRoot, sceneId: data.sceneId, sceneDirectory: data.scenes.find(scene => scene.id === data.sceneId)!.directory, directory: TEST_PATHS.researchRoot, canonicalDirectory: TEST_PATHS.researchRoot, sessionId: 'review-session', workspaceId: 'review-workspace', status: 'verified' }]
  html = module.exports.render(data, 'review')
  assert.equal((html.match(/data-test-scope="review"/g) || []).length, 1)
  assert.match(html, /data-test-session="review-session"/)
  assert.ok(html.includes(`title="${TEST_PATHS.researchRoot}"`), '文件目录跟随已核验会话而非导出目录')
  assert.ok(!html.includes(`title="${TEST_PATHS.movedRoot}"`))
  assert.match(html, /保留原复盘记录/)
  assert.ok(!html.includes('当前场景文档'))
  assert.ok(!html.includes('暂无复盘记录，可在下方对话中让 AI 进行复盘。'))
  assert.match(html, /调整文件预览与右侧面板宽度/)
  assert.match(html, /调整文件目录与对话高度/)
})
