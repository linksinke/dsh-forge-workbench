import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, cp, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { livePreview } from '../scripts/live-preview.mjs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'forge-live-')), source = join(root, 'source'), build = join(root, 'build')
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of [join(source, 'src'), join(source, 'src-tauri'), join(source, 'node_modules'), build]) await mkdir(path, { recursive: true })
  for (const [name, text] of Object.entries({ 'package.json': '{}', 'package-lock.json': '{"packages":{}}', 'node_modules/.package-lock.json': '{"packages":{}}', 'src/main.ts': 'export const value=1', 'src-tauri/lib.rs': 'original native', '.env': 'SYNTHETIC_SECRET', 'index.html': '<div></div>' })) await writeFile(join(source, name), text)
  const candidate = join(build, 'development/self-iteration/run-one/dsh-forge-workbench')
  await cp(source, candidate, { recursive: true, filter: path => !path.includes('node_modules') && !path.endsWith('.env') })
  const invoke = (action: string, validate = async () => {}) => livePreview({ action, project: { source, build }, runId: 'run-one', validate })
  return { source, build, candidate, invoke }
}
test('候选前端校验后同步到独立预览，检查点恢复且原源码/秘密不变', async t => {
  const f = await fixture(t), prepared = await f.invoke('prepare')
  assert.equal(prepared.prepared, true)
  assert.equal((await lstat(join(prepared.source!, 'node_modules'))).isSymbolicLink(), true)
  await assert.rejects(readFile(join(prepared.source!, '.env')), /ENOENT/)
  await writeFile(join(f.candidate, 'src/main.ts'), 'export const value=2')
  await writeFile(join(f.candidate, 'src/new.ts'), 'export const added=true')
  const synced = await f.invoke('sync', async directory => { assert.equal(await readFile(join(directory, 'src/main.ts'), 'utf8'), 'export const value=2') })
  assert.equal(synced.changed, 2)
  assert.equal(await readFile(join(prepared.source!, 'src/main.ts'), 'utf8'), 'export const value=2')
  assert.equal(await readFile(join(f.source, 'src/main.ts'), 'utf8'), 'export const value=1')
  const rolled = await f.invoke('rollback')
  assert.equal(rolled.checkpoints!.length, 2)
  assert.equal(await readFile(join(prepared.source!, 'src/main.ts'), 'utf8'), 'export const value=1')
  await assert.rejects(readFile(join(prepared.source!, 'src/new.ts')), /ENOENT/)
})
test('验证失败、预览并发编辑、原生改动和在途锁均保留现场，不覆盖', async t => {
  const f = await fixture(t), prepared = await f.invoke('prepare')
  await writeFile(join(f.candidate, 'src/main.ts'), 'invalid candidate')
  await assert.rejects(f.invoke('sync', async () => { throw Error('synthetic validation failed') }), /validation failed/)
  assert.equal(await readFile(join(prepared.source!, 'src/main.ts'), 'utf8'), 'export const value=1')
  await writeFile(join(f.candidate, 'src-tauri/lib.rs'), 'native changed')
  await assert.rejects(f.invoke('sync'), /NATIVE_OR_CONFIG_REBUILD_REQUIRED/)
  await writeFile(join(f.candidate, 'src-tauri/lib.rs'), 'original native')
  await writeFile(join(prepared.source!, 'src/main.ts'), 'manual edit')
  await assert.rejects(f.invoke('sync'), /CHANGED_OUTSIDE_WORKFLOW/)
  assert.equal(await readFile(join(prepared.source!, 'src/main.ts'), 'utf8'), 'manual edit')
  await writeFile(join(prepared.directory, 'operation.lock'), '{}')
  await assert.rejects(f.invoke('sync'), /EEXIST/)
})
test('开发运行库只复制清单程序资产，用户data/work与已有不同文件保留', async t => {
  const f = await fixture(t), runtime = join(f.build, 'runtime')
  for (const dir of ['app/meta', 'app/engine', 'data', 'work']) await mkdir(join(f.source, dir), { recursive: true })
  const files = { 'layout.json': '{"layoutVersion":2}', 'app/engine/program.js': 'synthetic program', 'data/private.json': 'synthetic private data', 'work/draft.md': 'synthetic draft' }
  for (const [name, content] of Object.entries(files)) await writeFile(join(f.source, name), content)
  const manifest = Object.entries(files).map(([path, content]) => ({ path, sha256: createHash('sha256').update(content).digest('hex') }))
  await writeFile(join(f.source, 'app/meta/release-manifest.json'), JSON.stringify({ files: manifest }))
  const script = fileURLToPath(new URL('../scripts/prepare-preview-runtime.mjs', import.meta.url))
  const run = () => spawnSync(process.execPath, [script, f.source, runtime], { encoding: 'utf8' })
  assert.equal(run().status, 0)
  assert.equal(await readFile(join(runtime, 'app/engine/program.js'), 'utf8'), 'synthetic program')
  await assert.rejects(readFile(join(runtime, 'data/private.json')), /ENOENT/)
  await assert.rejects(readFile(join(runtime, 'work/draft.md')), /ENOENT/)
  assert.equal(run().status, 0)
  await writeFile(join(runtime, 'app/engine/program.js'), 'manual program change')
  assert.notEqual(run().status, 0)
  assert.equal(await readFile(join(runtime, 'app/engine/program.js'), 'utf8'), 'manual program change')
})
