import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'vite'
import { initialData } from '../src/model/index.ts'
import { reserveIteration } from '../src/features/self-iteration/self-iteration.ts'
import { TEST_PATHS } from './variable.ts'

test('自我研发页呈现工程绑定、两种范围和真实会话；结束只显示待核验', async () => {
  const entry = '\0self-iteration-fixture'
  const result = await build({ configFile: false, logLevel: 'silent', resolve: { alias: { '@': resolve('src') } },
    plugins: [{ name: 'self-iteration-ui-host', enforce: 'pre', resolveId(id) {
      const name = id.replaceAll('\\', '/')
      if (id === 'self-iteration-fixture' || id === resolve('self-iteration-fixture')) return entry
      if (id === '@/lib/native' || /\/src\/lib\/native(?:\.ts)?$/.test(name) || id === '../../lib/native') return '\0self-test-native'
      if (id.endsWith('/chat/EngineChat') || id.endsWith('/chat/EngineChat.tsx')) return '\0self-test-chat'
    }, load(id) {
      if (id === '\0self-test-native') return 'export const native=false; export async function call(){throw Error("synthetic host only")}; export const rpc=call'
      if (id === '\0self-test-chat') return 'import React from "react";export const EngineUiBlockedContext=React.createContext(false); export function EngineChat({sessionId}){return React.createElement("div",{"data-test-session":sessionId},"synthetic conversation")} '
      if (id === entry) return `import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import {SelfIterationPage} from ${JSON.stringify(resolve('src/features/self-iteration/SelfIterationPage.tsx').replaceAll('\\','/'))}; import {WorkTrackingContext} from ${JSON.stringify(resolve('src/features/mission/WorkTracking.tsx').replaceAll('\\','/'))}; export function render(data){const tracking={current:()=>data,persist:async()=>{},send:async()=>{}};return renderToStaticMarkup(React.createElement(WorkTrackingContext.Provider,{value:tracking},React.createElement(SelfIterationPage,{data,engine:{status:'running',connected:true},sessions:[],report:()=>{},onSession:()=>{}})))}`
    } }],
    build: { ssr: 'self-iteration-fixture', write: false, minify: false, rolldownOptions: { external: /^(react|react-dom)(\/|$)/, output: { format: 'cjs', codeSplitting: false } } },
  })
  const chunk = (Array.isArray(result) ? result[0] : result).output.find(item => item.type === 'chunk')!
  const module = { exports: {} as { render: (data: ReturnType<typeof initialData>) => string } }
  new Function('require', 'module', 'exports', chunk.code)(createRequire(resolve('package.json')), module, module.exports)
  let data = initialData(TEST_PATHS.root), html = module.exports.render(data)
  assert.match(html, /自我研发/)
  for (const text of ['源码工程目录', '设计工程目录', '构建工程目录', '先分析与设计', '修改副本并验证']) assert.ok(html.includes(text))
  assert.match(html, /<option value="change" selected="">修改副本并验证/)
  assert.match(html, /disabled=""[^>]*>.*开始迭代/)
  data.selfIteration = { project: { source: `${TEST_PATHS.root}/source`, design: `${TEST_PATHS.root}/design`, build: `${TEST_PATHS.root}/build`, control: `${TEST_PATHS.root}/design/自我迭代` }, runs: [] }
  data = reserveIteration(data, { id: 'render', goal: '优化启动性能', mode: 'change', at: '2026-12-06T12:00:00Z' })
  const run = data.selfIteration!.runs[0]
  Object.assign(run, { directory: `${TEST_PATHS.root}/candidate`, recordDirectory: `${TEST_PATHS.root}/records`, workspaceId: 'workspace', sessionVerified: true })
  data.workLedger = { messages: [{ id: JSON.stringify([run.sessionId, run.requestId]), sessionId: run.sessionId, requestId: run.requestId, sceneId: data.sceneId, text: run.goal, source: 'workbench', phase: 'ended', createdAt: run.createdAt, updatedAt: run.createdAt }], issues: [], observations: [] }
  html = module.exports.render(data)
  assert.match(html, /data-test-session="self-render"/)
  assert.match(html, /本轮结束 · 等待核验/)
  assert.match(html, /role="status">本轮结束 · 等待核验</)
  assert.ok(!html.includes('>验证通过<'))
  assert.match(html, /不自动合并代码或发布程序/)
})
