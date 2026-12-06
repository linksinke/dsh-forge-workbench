import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'vite'
import { initialData } from '../src/model/index.ts'
import { TEST_PATHS } from './variable.ts'

test('文档工坊保持文件编辑入口并提供图形、版本、理念和安全图稿预览', async () => {
  const entry = '\0document-workshop-fixture'
  const result = await build({ configFile: false, logLevel: 'silent', resolve: { alias: { '@': resolve('src') } }, ssr: { noExternal: true }, plugins: [{ name: 'document-workshop-isolated-host', enforce: 'pre', resolveId(id) {
    if (id === 'document-workshop-fixture' || id === resolve('document-workshop-fixture')) return entry
    if (id === '@/lib/native' || /\/src\/lib\/native(?:\.ts)?$/.test(id.replaceAll('\\', '/'))) return '\0document-workshop-host'
  }, load(id) {
    if (id === '\0document-workshop-host') return 'export const native=false; export async function call(){throw Error("synthetic host only")}; export const rpc=call'
    if (id === entry) return `import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import {DocumentsPage} from ${JSON.stringify(resolve('src/features/documents/Documents.tsx').replaceAll('\\', '/'))}; import {DocumentCode,DocumentGraphics,DocumentVersions} from ${JSON.stringify(resolve('src/features/documents/DocumentWorkshop.tsx').replaceAll('\\', '/'))}; export function page(data){return renderToStaticMarkup(React.createElement(DocumentsPage,{data,update:()=>{},report:()=>{},workspaceDir:'synthetic-workspace'}))}; export function code(source){return renderToStaticMarkup(React.createElement(DocumentCode,{className:'language-svg'},source))}; export function drawing(document){return renderToStaticMarkup(React.createElement(DocumentGraphics,{document,edit:()=>{},exportGraphic:async()=>{}}))}; export function versions(document){return renderToStaticMarkup(React.createElement(DocumentVersions,{document,current:()=>document,commit:async()=>{},report:()=>{},exportArchive:async()=>{}}))}`
  } }], build: { ssr: 'document-workshop-fixture', write: false, minify: false, rolldownOptions: { external: /^(react|react-dom)(\/|$)/, output: { format: 'cjs', codeSplitting: false } } } })
  const chunk = (Array.isArray(result) ? result[0] : result).output.find(item => item.type === 'chunk')!
  const module = { exports: {} as { page: (data: ReturnType<typeof initialData>) => string; code: (source: string) => string; drawing: (document: object) => string; versions: (document: object) => string } }
  new Function('require', 'module', 'exports', chunk.code)(createRequire(resolve('package.json')), module, module.exports)
  const state = initialData(TEST_PATHS.root)
  const document = { id: 'synthetic-document', title: '合成文档', body: '# 合成章节', sceneId: state.sceneId, updatedAt: '2026-12-06T00:00:00Z' }
  state.documents = [document]
  const html = module.exports.page(state)
  for (const text of ['文档正文', '导出 .md', '图形绘制', '版本演进', '设计与修改理念', '追加方案骨架', '追加报告骨架', '文档章节']) assert.ok(html.includes(text), text)
  const drawing = module.exports.drawing(document)
  for (const text of ['自由画布', 'SVG 图稿', '流程图', '可编辑绘图画布', '图稿插入正文', '导出 SVG']) assert.ok(drawing.includes(text), text)
  assert.match(module.exports.versions(document), /保存新版本/)
  assert.match(module.exports.versions(document), /还没有版本/)
  const safe = module.exports.code('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="1" y="1" width="30" height="30" fill="#ffffff"/></svg>')
  assert.match(safe, /alt="文档图稿"/)
  assert.match(safe, /图稿源文/)
  const unsafe = module.exports.code('<svg><script>alert(1)</script></svg>')
  assert.ok(!unsafe.includes('<script>'))
  assert.ok(!unsafe.includes('<img'))
  assert.match(unsafe, /&lt;script&gt;/)
})
