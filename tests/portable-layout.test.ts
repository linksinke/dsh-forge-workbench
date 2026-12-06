import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, access, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
// @ts-expect-error Standalone runtime modules are not frontend modules.
import { layout, contract } from '../integrations/portable-layout.mjs'
// @ts-expect-error Standalone distribution builder.
import { packageLayout, executableReceipt } from '../scripts/package-layout-v2.mjs'
// @ts-expect-error Standalone MCP service.
import { createService } from '../integrations/creative-mcp/core.mjs'
// @ts-expect-error Standalone MCP policy.
import { policyStore } from '../integrations/local-mcp/policy.mjs'
import { initialData, hydrate } from '../src/model/index.ts'
import { programDirectory } from '../src/features/mission/program-workspace.ts'
// @ts-expect-error Standalone test-environment resolver.
import { resolveTestPython } from '../scripts/resolve-test-python.mjs'

const marker = JSON.stringify({ layoutVersion: 2, roots: contract.roots })
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

test('新版MCP注册保留旧服务、默认关闭、可重复执行且失败恢复', () => {
  const result = spawnSync(resolveTestPython().executable, ['-B', resolve('integrations/test_layout_v2.py')], { encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, PYTHONUTF8: '1' } })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /Ran 3 tests/)
})

test('旧实例继续旧布局，新标识路径统一且拒绝混放、损坏与链接', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-layout-'))
  assert.equal(layout(root).version, 1)
  assert.equal(layout(root).path('state'), join(root, 'data/app'))
  await writeFile(join(root, 'layout.json'), marker)
  assert.equal(layout(root).path('state'), join(root, 'data/state'))
  assert.equal(layout(root).path('node'), join(root, 'app/platform/node'))
  await mkdir(join(root, 'data/app'), { recursive: true })
  assert.throws(() => layout(root), /MIGRATION_REQUIRED/)
  const invalid = await mkdtemp(join(tmpdir(), 'forge-invalid-layout-'))
  await writeFile(join(invalid, 'layout.json'), JSON.stringify({ layoutVersion: 2, roots: { ...contract.roots, data: '../outside' } }))
  assert.throws(() => layout(invalid), /LAYOUT_INVALID/)
  const linked = await mkdtemp(join(tmpdir(), 'forge-linked-layout-'))
  await writeFile(join(linked, 'layout.json'), marker)
  await symlink(invalid, join(linked, 'data'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => layout(linked).path('state'), /LINK_REJECTED/)
})

test('新版创作配置与作业隔离，配置不自动开启能力，原目录不产生', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-layout-service-'))
  await writeFile(join(root, 'layout.json'), marker)
  const service = await createService(root)
  await service.dispatch('configure', { workspace: root })
  assert.equal(service.jobs, join(root, 'data/state/creative/jobs'))
  await access(join(root, 'data/config/creative/creative-tools.local.json'))
  assert.equal((await service.dispatch('status')).enabled, false)
  const policy = await policyStore(root)
  await policy.update({ ability: 'desktop', enabled: true })
  await policy.update({ ability: 'desktop', enabled: false })
  assert.equal((await policy.read()).desktop.enabled, false)
  await access(join(root, 'data/config/local-mcp/policy.local.json'))
  await assert.rejects(access(join(root, 'data/creative')))
})

test('状态目录减少app与services层，旧实例续读原目录，冲突拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-flat-state-'))
  await writeFile(join(root, 'layout.json'), marker)
  assert.equal(layout(root).path('state'), join(root, 'data/state'))
  assert.equal(layout(root).path('creative-state'), join(root, 'data/state/creative'))
  const old = join(root, contract.previousStatePaths.state)
  const creative = join(root, contract.previousStatePaths['creative-state'])
  await mkdir(old, { recursive: true }); await mkdir(creative, { recursive: true })
  await writeFile(join(old, 'workbench.sqlite'), 'SYNTHETIC_OLD_DATABASE')
  assert.equal(layout(root).path('state'), old)
  const service = await createService(root)
  assert.equal(service.jobs, join(creative, 'jobs'))
  assert.equal(await readFile(join(old, 'workbench.sqlite'), 'utf8'), 'SYNTHETIC_OLD_DATABASE')
  await writeFile(join(root, 'data/state/workbench.sqlite-wal'), 'SYNTHETIC_WAL')
  assert.throws(() => layout(root).path('state'), /STATE_CONFLICT/)
  await mkdir(join(root, 'data/state/creative'), { recursive: true })
  assert.throws(() => layout(root).path('creative-state'), /STATE_CONFLICT/)
})

test('新版默认场景与程序目录匹配，历史显式工作区不改，刷新保留布局', () => {
  const root = 'X:\\中文 空格程序'
  const fresh = initialData(root, 2)
  assert.equal(fresh.scenes[0].directory, `${root}\\work\\scenes\\daily`)
  assert.equal(programDirectory(fresh), `${root}\\work\\default`)
  assert.equal(programDirectory({ ...fresh, programWorkspace: { directory: 'Y:\\外部项目' } }), 'Y:\\外部项目')
  assert.equal(hydrate(fresh, root).layoutVersion, 2)
  assert.equal(hydrate(null, root, 2).scenes[0].directory, fresh.scenes[0].directory)
})

export async function packageFixture() {
  const root = await mkdtemp(join(tmpdir(), 'forge-package-v2-'))
  const runtimeSource = join(root, '旧程序 中文 空格')
  await mkdir(runtimeSource)
  async function file(name: string, content = 'synthetic fixture, never executed') {
    const path = join(runtimeSource, name); await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, content)
  }
  for (const name of ['bundled-runtime/node/node.exe', 'bundled-runtime/node/LICENSE', 'bundled-runtime/engine/package-lock.json', 'bundled-runtime/engine/node_modules/@deepseek-ai/dsh/lib/bin.js', 'bundled-runtime/engine/node_modules/@deepseek-ai/dsh/LICENSE', 'bundled-runtime/vc-runtime/runtime-manifest.json', 'bundled-runtime/webview2/msedgewebview2.exe', 'bundled-runtime/webview2/runtime-manifest.json', 'bundled-runtime/browser/moli/moli.exe']) await file(name)
  for (const name of ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) await file(`bundled-runtime/vc-runtime/${name}`)
  await file('bundled-runtime/engine/node_modules/@deepseek-ai/dsh/package.json', JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.3-alpha.3' }))
  await file('bundled-runtime/pnpm/package.json',JSON.stringify({name:'pnpm',version:'11.25.0',license:'MIT',bin:{pnpm:'bin/pnpm.mjs'}}))
  for (const name of ['bin/pnpm.mjs','dist/pnpm.mjs','LICENSE']) await file(`bundled-runtime/pnpm/${name}`)
  await file('data/private.txt', 'SYNTHETIC_PRIVATE_DO_NOT_COPY')
  await file('程序工作区/草稿.md', 'SYNTHETIC_DRAFT_DO_NOT_COPY')
  await file('bundled-runtime/creative/core.mjs.before-final-validation', 'DO_NOT_COPY')
  const executable = join(root, 'synthetic.exe'); await writeFile(executable, 'SYNTHETIC_LAYOUT_TEST_BINARY_NEVER_RUN')
  await executableReceipt(executable)
  return { root, runtimeSource, executable, destination: join(root, '新程序 中文 空格'), sdkSource: resolve('integrations/message-mcp') }
}

test('真实打包器仅复制白名单及自包含MCP运行时，预检无写入，旧数据原样保留', async () => {
  const fixture = await packageFixture()
  const before = digest(await readFile(join(fixture.runtimeSource, 'data/private.txt')))
  await packageLayout({ ...fixture, checkOnly: true })
  await assert.rejects(access(fixture.destination))
  const result = await packageLayout({ ...fixture, sdkSource: undefined })
  assert.ok(result.files > 10)
  const manifest = JSON.parse(await readFile(join(fixture.destination, 'app/meta/release-manifest.json'), 'utf8'))
  assert.ok(manifest.files.every((f: { path: string }) => !/^(data|work)\//.test(f.path)))
  assert.ok(!manifest.files.some((f: { path: string }) => f.path.includes('before-final-validation')))
  await access(join(fixture.destination, 'app/services/mcp-sdk/runtime.mjs'))
  await access(join(fixture.destination, 'app/services/mcp-sdk/THIRD_PARTY_NOTICES.md'))
  await assert.rejects(access(join(fixture.destination, 'app/services/mcp-sdk/node_modules')))
  await assert.rejects(access(join(fixture.destination, 'app/services/mcp-sdk/package-lock.json')))
  assert.equal(manifest.sdkProvenance.bundled, true)
  assert.ok(manifest.sdkProvenance.bytes < 5 * 1024 * 1024)
  await access(join(fixture.destination, 'app/packages/mcp/forge-message-mcp/0.1.0/src/features/operations/wechat-watch-model.ts'))
  assert.equal(digest(await readFile(join(fixture.runtimeSource, 'data/private.txt'))), before)
  await assert.rejects(packageLayout(fixture), /DESTINATION_EXISTS/)
  const sdkRequire = createRequire(resolve('integrations/message-mcp/package.json'))
  const { Client } = await import(pathToFileURL(sdkRequire.resolve('@modelcontextprotocol/sdk/client/index.js')).href)
  const { StdioClientTransport } = await import(pathToFileURL(sdkRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href)
  const template = JSON.parse(await readFile(join(fixture.destination, 'app/meta/mcp-servers.template.json'), 'utf8'))
  for (const [name, spec] of Object.entries(template.servers) as [string, { args: string[] }][]) {
    const client = new Client({ name: 'isolated-layout-test', version: '1' })
    const transport = new StdioClientTransport({ command: process.execPath, args: spec.args, cwd: join(fixture.destination, 'work/default'), stderr: 'pipe' })
    try {
      await client.connect(transport)
      const response = await client.listTools()
      assert.ok(Array.isArray(response.tools), name)
      if (name === 'forge-desktop') assert.equal(response.tools.length, 0)
      if (name === 'forge-creative') assert.ok(!response.tools.some((t: { name: string }) => t.name === 'creative_submit'))
    } finally { await client.close() }
  }
  const archive = join(fixture.root, '中文 空格发行.zip')
  const fixedRelease = join(fixture.root, 'release')
  for (const name of ['app', 'data', 'work']) await mkdir(join(fixedRelease, name), { recursive: true })
  await writeFile(join(fixedRelease, 'layout.json'), marker)
  await writeFile(join(fixedRelease, 'DSH-Forge.exe'), 'SYNTHETIC_OLD_EXE')
  await writeFile(join(fixedRelease, 'data/private.txt'), 'SYNTHETIC_EXISTING_DATA')
  await writeFile(join(fixedRelease, 'work/draft.md'), 'SYNTHETIC_EXISTING_DRAFT')
  const powershell = process.env.FORGE_PACKAGE_POWERSHELL || join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  // Repackage a freshly emitted v2 runtime, without the explicit SDK override that hid the regression.
  const ps = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', resolve('scripts/package-portable.ps1'), '-BuildRoot', fixture.root, '-RuntimeSource', fixture.destination, '-Executable', fixture.executable, '-NodeExecutable', process.execPath, '-ArchivePath', archive], { windowsHide: true, encoding: 'utf8', timeout: 180000 })
  assert.equal(ps.status, 0, `${ps.stdout}\n${ps.stderr}`)
  assert.equal(await readFile(join(fixedRelease, 'DSH-Forge.exe'), 'utf8'), 'SYNTHETIC_LAYOUT_TEST_BINARY_NEVER_RUN')
  assert.equal(await readFile(join(fixedRelease, 'data/private.txt'), 'utf8'), 'SYNTHETIC_EXISTING_DATA')
  assert.equal(await readFile(join(fixedRelease, 'work/draft.md'), 'utf8'), 'SYNTHETIC_EXISTING_DRAFT')
  await assert.rejects(access(join(fixture.root, 'build-cache/release-update.lock')))
  const checkDestination = join(fixture.root, 'next-package')
  await packageLayout({ ...fixture, runtimeSource: fixedRelease, destination: checkDestination, sdkSource: undefined, checkOnly: true })
  await assert.rejects(access(checkDestination))
  await assert.rejects(packageLayout({ ...fixture, runtimeSource: fixedRelease, destination: checkDestination, sdkSource: join(fixedRelease, 'app/services/mcp-sdk'), checkOnly: true }), /SDK_BUILD_SOURCE_MISSING/)
  const zipCheck = spawnSync(resolveTestPython().executable, ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); names=z.namelist(); assert len(names)==len(set(names)); assert "DSH-Forge/layout.json" in names; assert "DSH-Forge/app/services/mcp-sdk/runtime.mjs" in names; assert not any(n.startswith("DSH-Forge/app/services/mcp-sdk/node_modules/") for n in names); assert "DSH-Forge/data/" in names; assert not any(n.startswith("DSH-Forge/data/") and n not in {"DSH-Forge/data/","DSH-Forge/data/extensions/installed/","DSH-Forge/data/extensions/sources/"} for n in names); assert not any(n.startswith("DSH-Forge/程序工作区/") for n in names); assert not any("before-final-validation" in n for n in names); print(len(names))', archive], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
  assert.equal(zipCheck.status, 0, zipCheck.stderr)
  await writeFile(fixture.executable, 'changed')
  await assert.rejects(packageLayout({ ...fixture, destination: join(fixture.root, 'changed') }), /LAYOUT_AWARE_EXECUTABLE_REQUIRED/)
})

test('没有目录版本构建回执的旧EXE不能打入新版目录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-old-exe-'))
  await writeFile(join(root, 'old.exe'), 'old')
  await assert.rejects(packageLayout({ runtimeSource: root, executable: join(root, 'old.exe'), destination: join(root, '..', 'never-created') }), /ENOENT/)
})
