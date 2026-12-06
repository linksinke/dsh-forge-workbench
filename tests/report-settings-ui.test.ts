import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'vite'
import { initialData } from '../src/model/index.ts'
import { emptyWorkReports } from '../src/features/reports/work-reports.ts'
import { TEST_PATHS } from './variable.ts'

test('报告设置渲染默认未登记、时间配置、明确登记入口和旧任务管理提示', async () => {
  const entry = '\0report-settings-fixture'
  const result = await build({ configFile: false, logLevel: 'silent', resolve: { alias: { '@': resolve('src') } },
    plugins: [{ name: 'report-settings-isolated-host', enforce: 'pre', resolveId(id) {
      if (id === 'report-settings-fixture' || id === resolve('report-settings-fixture')) return entry
      if (id === '@/lib/native' || /\/src\/lib\/native(?:\.ts)?$/.test(id.replaceAll('\\','/'))) return '\0report-settings-host'
    }, load(id) {
      if (id === '\0report-settings-host') return 'export const native=true; export async function call(){throw Error("synthetic host only")}; export const rpc=call'
      if (id === entry) return `import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import {WorkReportSettings} from ${JSON.stringify(resolve('src/features/reports/WorkReportSettings.tsx').replaceAll('\\','/'))}; export function render(data,connected){return renderToStaticMarkup(React.createElement(WorkReportSettings,{data,connected,update:()=>{},persist:async()=>{},report:()=>{}}))}`
    } }],
    build: { ssr: 'report-settings-fixture', write: false, minify: false, rolldownOptions: { external: /^(react|react-dom)(\/|$)/, output: { format: 'cjs', codeSplitting: false } } },
  })
  const chunk = (Array.isArray(result) ? result[0] : result).output.find(item => item.type === 'chunk')!
  const module = { exports: {} as { render: (data: ReturnType<typeof initialData>, connected: boolean) => string } }
  new Function('require', 'module', 'exports', chunk.code)(createRequire(resolve('package.json')), module, module.exports)
  const data = initialData(TEST_PATHS.root)
  let html = module.exports.render(data, true)
  assert.match(html, /首次连接不会创建或启用报告任务/)
  assert.match(html, /disabled=""[^>]*>登记到 Harness/)
  assert.ok(!html.includes('checked=""'))
  assert.equal((html.match(/>立即生成</g) || []).length, 3)
  data.workReports = emptyWorkReports(); data.workReports.schedules.weekly.enabled = true
  html = module.exports.render(data, true)
  assert.match(html, /<button type="button" class="button primary">登记到 Harness/)
  assert.match(html, /<option value="7">周日/)
  assert.match(module.exports.render(data, false), /disabled=""[^>]*>登记到 Harness/)
  data.factoryPresets = { schemaVersion: 1, entries: { 'schedule:report-weekly:v1': { state: 'installed', engineId: 'synthetic' } } }
  html = module.exports.render(data, true)
  assert.match(html, /已登记，请在 Harness 调整时间与启停/)
  assert.match(html, /disabled=""[^>]*>登记到 Harness/)
})
