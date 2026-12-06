import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
// @ts-expect-error Standalone release updater.
import { checkReleaseProcesses, checkReleaseTarget, preflightRelease, publishCandidate, publishRelease } from '../scripts/publish-release.mjs'
// @ts-expect-error Shared runtime contract.
import { contract } from '../integrations/portable-layout.mjs'

const marker = JSON.stringify({ layoutVersion: 2, roots: contract.roots })
async function fixture(existing = true) {
  const root = await mkdtemp(join(tmpdir(), 'forge-fixed-release-'))
  const stage = join(root, '候选 中文'), destination = join(root, 'release')
  await mkdir(stage)
  async function file(root: string, name: string, content: string) {
    await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), content)
  }
  const files = []
  for (const [path, content] of Object.entries({ 'DSH-Forge.exe': 'synthetic new exe', 'layout.json': marker, '使用说明.md': '说明', 'app/meta/version.txt': 'new runtime' })) {
    await file(stage, path, content)
    files.push({ path, sha256: createHash('sha256').update(content).digest('hex') })
  }
  await file(stage, 'app/meta/release-manifest.json', JSON.stringify({ layoutVersion: 2, instanceDataIncluded: false, files }))
  for (const name of ['data/extensions/installed', 'work/default']) await mkdir(join(stage, name), { recursive: true })
  if (existing) {
    await file(destination, 'layout.json', marker)
    await file(destination, 'DSH-Forge.exe', 'old exe')
    await file(destination, 'app/old.txt', 'old runtime')
    await file(destination, 'data/state/app/workbench.sqlite-wal', 'SYNTHETIC_PRIVATE_WAL')
    await file(destination, 'work/default/草稿.md', 'SYNTHETIC_DRAFT')
    await file(destination, 'keep-unknown.txt', 'preserve unknown root asset')
  }
  return { root, stage, destination }
}
const noProcess = () => {}

test('编译前预检独立拒绝残留锁和孤立partial，不触碰旧程序或清现场', async () => {
  const item = await fixture(), cache = join(item.root, 'build-cache')
  await mkdir(cache)
  const partial = join(cache, 'release-staging.partial-synthetic')
  await mkdir(partial)
  await assert.rejects(preflightRelease(item.destination, noProcess), /PARTIALS:release-staging.partial-synthetic/)
  const lock = join(cache, 'release-update.lock')
  await writeFile(lock, 'synthetic-owner')
  await assert.rejects(preflightRelease(item.destination, noProcess), /RELEASE_PREVIOUS_UPDATE_PENDING/)
  assert.equal(await readFile(lock, 'utf8'), 'synthetic-owner')
  assert.ok((await readdir(cache)).includes('release-staging.partial-synthetic'))
  assert.equal(await readFile(join(item.destination, 'DSH-Forge.exe'), 'utf8'), 'old exe')
})

test('组包内部生成partial后失败仍保留锁，不能误当成纯预检失败', async () => {
  const item = await fixture()
  await assert.rejects(publishRelease({ destination: item.destination }, { checkProcesses: noProcess, packageLayout: async ({ destination }: { destination: string }) => {
    await mkdir(destination + '.partial-synthetic'); throw new Error('SYNTHETIC_INVENTORY_FAILURE')
  } }), /SYNTHETIC_INVENTORY_FAILURE/)
  assert.ok((await readdir(join(item.root, 'build-cache'))).includes('release-update.lock'))
  await assert.rejects(preflightRelease(item.destination, noProcess), /RELEASE_PREVIOUS_UPDATE_PENDING/)
})

test('真实Windows构建预检在测试编译前拒绝锁；Package规划ZIP且不落包', { skip: process.platform !== 'win32' }, async () => {
  const powershell = join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const root = await mkdtemp(join(tmpdir(), 'forge-build-options-'))
  const args = ['-NoProfile', '-NonInteractive', '-File', resolve('scripts/build-windows.ps1'), '-BuildRoot', root, '-NodeDirectory', dirname(process.execPath), '-SkipTests', '-CheckOnly']
  const options = { encoding: 'utf8' as const, windowsHide: true, timeout: 60000 }
  const pnpm = join(root, 'pnpm')
  await mkdir(join(pnpm, 'bin'), { recursive: true }); await mkdir(join(pnpm, 'dist'))
  await writeFile(join(pnpm, 'package.json'), JSON.stringify({ name: 'pnpm', version: '11.25.0', bin: { pnpm: 'bin/pnpm.mjs' }, license: 'MIT' }))
  for (const name of ['bin/pnpm.mjs', 'dist/pnpm.mjs', 'LICENSE']) await writeFile(join(pnpm, name), 'synthetic preflight fixture')
  const planned = spawnSync(powershell, [...args, '-Package', '-PnpmSource', pnpm], options)
  assert.equal(planned.status, 0, planned.stdout + planned.stderr)
  assert.match(planned.stdout, /DSH-Forge-portable-\d{8}-\d{6}-\d{3}\.zip/)
  assert.match(planned.stdout, /RustTestProfile\s*:\s*release/)
  assert.deepEqual(await readdir(root), ['pnpm'])
  const missingSdk = spawnSync(powershell, [...args, '-SdkSource', join(root, 'missing-sdk')], options)
  assert.notEqual(missingSdk.status, 0)
  assert.match(missingSdk.stdout + missingSdk.stderr, /SDK_BUILD_SOURCE_MISSING/)
  assert.ok(!missingSdk.stdout.includes('RustTestProfile'))
  assert.deepEqual(await readdir(root), ['pnpm'])
  const locked = await fixture(); await mkdir(join(locked.root, 'build-cache')); await writeFile(join(locked.root, 'build-cache/release-update.lock'), 'synthetic')
  const rejected = spawnSync(powershell, [...args.slice(0, 5), locked.root, ...args.slice(6)], options)
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stdout + rejected.stderr, /RELEASE_PREVIOUS_UPDATE_PENDING/)
  assert.ok(!rejected.stdout.includes('pnpm'))
  assert.equal(await readFile(join(locked.destination, 'DSH-Forge.exe'), 'utf8'), 'old exe')
})

test('组包预检失败未开始替换时释放自身锁，可直接重试且旧程序不变', async () => {
  const item = await fixture()
  const hooks = { checkProcesses: noProcess, packageLayout: async () => { throw new Error('SYNTHETIC_PREFLIGHT_MISSING_INPUT') } }
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(publishRelease({ destination: item.destination }, hooks), /SYNTHETIC_PREFLIGHT_MISSING_INPUT/)
    assert.ok(!(await readdir(join(item.root, 'build-cache'))).includes('release-update.lock'))
  }
  assert.equal(await readFile(join(item.destination, 'DSH-Forge.exe'), 'utf8'), 'old exe')
  assert.equal(await readFile(join(item.destination, 'data/state/app/workbench.sqlite-wal'), 'utf8'), 'SYNTHETIC_PRIVATE_WAL')
})

test('组包已生成暂存后失败保留锁与现场，不自动重入发布', async () => {
  const item = await fixture()
  const hooks = { checkProcesses: noProcess, packageLayout: async ({ destination }: { destination: string }) => {
    await mkdir(destination)
    throw new Error('SYNTHETIC_STAGE_FAILURE')
  } }
  await assert.rejects(publishRelease({ destination: item.destination }, hooks), /SYNTHETIC_STAGE_FAILURE/)
  const lock = JSON.parse(await readFile(join(item.root, 'build-cache/release-update.lock'), 'utf8'))
  assert.equal(lock.destination, item.destination)
  await assert.rejects(publishRelease({ destination: item.destination }, hooks), /RELEASE_PREVIOUS_UPDATE_PENDING/)
  assert.equal(await readFile(join(item.destination, 'DSH-Forge.exe'), 'utf8'), 'old exe')
})

test('Windows真实进程检查能发现当前Node所在目录的占用', { skip: process.platform !== 'win32' }, () => {
  assert.throws(() => checkReleaseProcesses(dirname(process.execPath)), /RELEASE_IN_USE/)
})

test('固定release仅换程序，保留数据作品未知文件，旧程序存回退目录', async () => {
  const item = await fixture()
  const result = await publishCandidate(item, { checkProcesses: noProcess })
  assert.equal(result.destination, item.destination)
  assert.equal(await readFile(join(item.destination, 'DSH-Forge.exe'), 'utf8'), 'synthetic new exe')
  assert.equal(await readFile(join(item.destination, 'data/state/app/workbench.sqlite-wal'), 'utf8'), 'SYNTHETIC_PRIVATE_WAL')
  assert.equal(await readFile(join(item.destination, 'work/default/草稿.md'), 'utf8'), 'SYNTHETIC_DRAFT')
  assert.equal(await readFile(join(item.destination, 'keep-unknown.txt'), 'utf8'), 'preserve unknown root asset')
  assert.equal(await readFile(join(result.backup, 'DSH-Forge.exe'), 'utf8'), 'old exe')
  assert.equal(await readFile(join(result.backup, 'app/old.txt'), 'utf8'), 'old runtime')
  assert.equal(JSON.parse(await readFile(join(result.backup, 'update.json'), 'utf8')).status, 'complete')
})

test('程序替换中途失败恢复原程序，候选及用户资料可恢复', async () => {
  const item = await fixture()
  let injected = false
  await assert.rejects(publishCandidate(item, { checkProcesses: noProcess, rename: async (from: string, to: string) => {
    if (!injected && from === join(item.stage, 'DSH-Forge.exe')) { injected = true; throw new Error('SYNTHETIC_LOCKED_EXE') }
    return rename(from, to)
  } }), /RELEASE_ROLLED_BACK/)
  assert.equal(await readFile(join(item.destination, 'DSH-Forge.exe'), 'utf8'), 'old exe')
  assert.equal(await readFile(join(item.destination, 'app/old.txt'), 'utf8'), 'old runtime')
  assert.equal(await readFile(join(item.destination, 'data/state/app/workbench.sqlite-wal'), 'utf8'), 'SYNTHETIC_PRIVATE_WAL')
  assert.equal(await readFile(join(item.stage, 'app/meta/version.txt'), 'utf8'), 'new runtime')
})

test('进程占用、旧布局和篡改候选在更新前拒绝', async () => {
  const item = await fixture()
  await assert.rejects(publishCandidate(item, { checkProcesses: () => { throw new Error('RELEASE_IN_USE') } }), /RELEASE_IN_USE/)
  await writeFile(join(item.stage, 'DSH-Forge.exe'), 'tampered')
  await assert.rejects(publishCandidate(item, { checkProcesses: noProcess }), /HASH_MISMATCH/)
  assert.equal(await readFile(join(item.destination, 'DSH-Forge.exe'), 'utf8'), 'old exe')
  await writeFile(join(item.destination, 'layout.json'), '{"layoutVersion":1}')
  await assert.rejects(checkReleaseTarget(item.destination, noProcess), /LAYOUT_V2_REQUIRED/)
})

test('首次固定release安装建空数据工作根，发行不得携带私有文件', async () => {
  const item = await fixture(false)
  await writeFile(join(item.stage, 'data/private.txt'), 'synthetic private')
  await assert.rejects(publishCandidate(item, { checkProcesses: noProcess }), /UNLISTED_FILE/)
  const clean = await fixture(false)
  await publishCandidate(clean, { checkProcesses: noProcess })
  assert.deepEqual(await readdir(join(clean.destination, 'data')), [])
  assert.deepEqual(await readdir(join(clean.destination, 'work')), [])
})

test('链接根与嵌套候选禁止用于固定release替换', async () => {
  const item = await fixture(false)
  const outside = join(item.root, 'outside'); await mkdir(outside)
  await symlink(outside, item.destination, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(checkReleaseTarget(item.destination, noProcess), /LINK_REJECTED/)
  await assert.rejects(publishCandidate({ stage: join(item.destination, 'nested'), destination: item.destination }, { checkProcesses: noProcess }), /SEPARATE/)
})
