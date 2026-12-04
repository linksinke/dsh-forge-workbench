/** Clean distribution builder. Reads public dependency packages only; never copies instance data. */
import { readFile, writeFile, mkdir, readdir, lstat, cp, rename, access } from 'node:fs/promises'
import { resolve, join, dirname, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { contract, layout } from '../integrations/portable-layout.mjs'
import { resolvePnpm } from './prepare-pnpm.mjs'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
const exists = async path => access(path).then(() => true, () => false)
const serviceFiles = {
  creative: ['creative-mcp', ['core.mjs', 'worker.mjs', 'cli.mjs', 'recipe.py', 'server.mjs', 'README.md', 'catalog.mjs', 'catalog-cli.mjs', 'drawing.mjs']],
  desktop: ['desktop-mcp', ['core.mjs', 'driver.ps1', 'server.mjs']],
  'local-mcp': ['local-mcp', ['policy.mjs', 'cli.mjs']],
}
export async function executableReceipt(executable) {
  const bytes = await readFile(executable)
  const value = { layoutVersion: 2, executableSha256: digest(bytes), sourceContractSha256: digest(await readFile(join(source, 'integrations/portable-layout.json'))) }
  await writeFile(`${executable}.layout.json`, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  return value
}
export async function packageLayout({ runtimeSource, executable, destination, sdkSource, pnpmSource, toolsRoot, checkOnly = false }) {
  runtimeSource = resolve(runtimeSource); executable = resolve(executable); destination = resolve(destination)
  const rel = relative(runtimeSource, destination)
  if (destination === runtimeSource || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))) throw new Error('DESTINATION_MUST_BE_SEPARATE')
  // Every generation has a fresh directory. Existing instances are never updated in place.
  if (await exists(destination)) throw new Error('DESTINATION_EXISTS_USE_NEW_DIRECTORY')
  const paths = layout(runtimeSource)
  const receipt = await json(`${executable}.layout.json`)
  const exeBytes = await readFile(executable)
  if (receipt.layoutVersion !== 2 || receipt.executableSha256 !== digest(exeBytes) || receipt.sourceContractSha256 !== digest(await readFile(join(source, 'integrations/portable-layout.json')))) throw new Error('LAYOUT_AWARE_EXECUTABLE_REQUIRED')
  pnpmSource = await resolvePnpm({ explicit: pnpmSource, runtimePath: paths.path('pnpm'), toolsRoot, prepare: !checkOnly })
  const inputs = []
  for (const key of ['engine', 'node', 'vc-runtime', 'webview2', 'moli']) inputs.push({ source: paths.path(key), target: contract.paths[key][1] })
  const required = [['node', 'node.exe'], ['node', 'LICENSE'], ['engine', 'package-lock.json'], ['engine', 'node_modules/@deepseek-ai/dsh/lib/bin.js'], ['vc-runtime', 'runtime-manifest.json'], ['webview2', 'msedgewebview2.exe'], ['webview2', 'runtime-manifest.json']]
  for (const name of ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) required.push(['vc-runtime', name])
  for (const [key, name] of required) if (!await exists(join(paths.path(key), name))) throw new Error(`RUNTIME_FILE_MISSING:${key}/${name}`)
  const engine = await json(join(paths.path('engine'), 'node_modules/@deepseek-ai/dsh/package.json'))
  if (engine.version !== '0.2.3-alpha.3') throw new Error('ENGINE_VERSION_MISMATCH')
  let moliFound = false
  async function inspectTree(path) {
    const info = await lstat(path)
    if (info.isSymbolicLink()) throw new Error('PACKAGE_LINK_REJECTED')
    if (info.isDirectory()) for (const entry of await readdir(path)) await inspectTree(join(path, entry))
    else if (!info.isFile()) throw new Error('PACKAGE_SPECIAL_FILE_REJECTED')
    if (info.isFile() && /(?:^|[\\/])moli\.exe$/i.test(path)) moliFound = true
  }
  for (const input of inputs) await inspectTree(input.source)
  if (!moliFound) throw new Error('MOLI_MISSING')
  const pnpm = await json(join(pnpmSource,'package.json'))
  if (pnpm.name !== 'pnpm' || pnpm.version !== '11.25.0' || pnpm.bin?.pnpm !== 'bin/pnpm.mjs') throw new Error('BUNDLED_PNPM_VERSION_MISMATCH')
  for (const name of ['bin','dist','package.json','LICENSE']) await inspectTree(join(pnpmSource,name))
  sdkSource = resolve(sdkSource || paths.path('sdk'))
  const expectedLock = await readFile(join(source, 'integrations/message-mcp/package-lock.json'))
  const actualLock = await json(join(sdkSource, 'package-lock.json'))
  const normalizeLock = value => { const copy = structuredClone(value); delete copy.name; if (copy.packages?.['']) delete copy.packages[''].name; return copy }
  if (JSON.stringify(normalizeLock(actualLock)) !== JSON.stringify(normalizeLock(JSON.parse(expectedLock)))) throw new Error('SDK_LOCK_MISMATCH')
  const sdk = await json(join(sdkSource, 'node_modules/@modelcontextprotocol/sdk/package.json'))
  if (sdk.version !== '1.32.2') throw new Error('SDK_VERSION_MISMATCH')
  const lock = JSON.parse(expectedLock)
  for (const [name, value] of Object.entries(lock.packages)) {
    if (!name || value.dev || value.optional) continue
    const actual = await json(join(sdkSource, name, 'package.json'))
    if (actual.version !== value.version) throw new Error('SDK_DEPENDENCY_CLOSURE_MISMATCH')
  }
  const sdkRequire = createRequire(join(sdkSource, 'package.json'))
  for (const name of ['server/index', 'server/stdio', 'types']) sdkRequire.resolve(`@modelcontextprotocol/sdk/${name}.js`)
  await inspectTree(join(sdkSource, 'node_modules'))
  const fileInputs = []
  for (const [key, [folder, names]] of Object.entries(serviceFiles)) for (const name of names) fileInputs.push({ source: join(source, 'integrations', folder, name), target: `${contract.paths[key][1]}/${name}` })
  for (const name of ['portable-layout.json', 'portable-layout.mjs']) fileInputs.push({ source: join(source, 'integrations', name), target: `runtime/services/${name}` })
  for (const name of ['portable-layout.json', 'portable_layout.py', 'mcp_profile.py', 'register-bundled-mcp.py']) fileInputs.push({ source: join(source, 'integrations', name), target: `runtime/app/installers/${name}` })
  const message = contract.paths.message[1]
  for (const name of ['package.json', 'package-lock.json', 'core.mjs', 'policy.mjs', 'server.mjs', 'README.md']) fileInputs.push({ source: join(source, 'integrations/message-mcp', name), target: `${message}/integrations/message-mcp/${name}` })
  for (const name of ['src/features/operations/wechat-watch-model.ts', 'src-tauri/src/wechat_watch.ps1']) fileInputs.push({ source: join(source, name), target: `${message}/${name}` })
  for (const input of fileInputs) await inspectTree(input.source)
  // Factory packages require an explicit, reviewed inventory. Never ingest installed instance packages.
  const factory = await json(join(source, 'integrations/factory-packages.json'))
  for (const pkg of factory.packages) {
    if (pkg.id !== 'forge-work-report-presets' || pkg.version !== '1.0.0' || pkg.source !== 'integrations/factory/reporting' || pkg.target !== 'runtime/packages/plugins/forge-work-report-presets/1.0.0') throw new Error('FACTORY_PACKAGE_REVIEW_REQUIRED')
    const names = ['package.json','package-lock.json','index.mjs','cordis.patch.yml','LICENSE','skills/forge-work-reports/SKILL.md']
    for (const name of names) {
      const input = { source: join(source,pkg.source,name), target: `${pkg.target}/${name}` }
      await inspectTree(input.source); fileInputs.push(input)
    }
    const manifest = await json(join(source,pkg.source,'package.json'))
    if (manifest.name !== pkg.name || manifest.version !== pkg.version || manifest.license !== pkg.license || manifest.engines?.dsh !== engine.version || manifest.dependencies && Object.keys(manifest.dependencies).length) throw new Error('FACTORY_PACKAGE_MANIFEST_MISMATCH')
  }
  const licenses = [[join(paths.path('node'), 'LICENSE'), 'Node-LICENSE.txt'], [join(paths.path('engine'), 'node_modules/@deepseek-ai/dsh/LICENSE'), 'DeepSeek-Harness-LICENSE.txt'], [join(source, 'public/fonts/OFL.txt'), 'InstrumentSans-OFL.txt'], [join(source, 'node_modules/@tauri-apps/cli/LICENSE-MIT'), 'Tauri-LICENSE-MIT.txt'], [join(source, 'node_modules/@tauri-apps/cli/LICENSE-APACHE-2.0'), 'Tauri-LICENSE-APACHE.txt']]
  for (const [origin, name] of licenses) {
    if (!await exists(origin)) throw new Error(`LICENSE_MISSING:${name}`)
    await inspectTree(origin)
  }
  const preflight = { layoutVersion: 2, checkOnly, publicRuntimeComponents: inputs.length, pnpmSource, pnpmVersion: pnpm.version, sdkVersion: sdk.version, sdkLockSha256: digest(expectedLock), instanceDataIncluded: false }
  if (checkOnly) return preflight
  const stage = `${destination}.partial-${randomUUID()}`
  await mkdir(dirname(destination), { recursive: true })
  await mkdir(stage, { recursive: false })
  try {
    for (const input of inputs) { const target = join(stage, input.target); await mkdir(dirname(target), { recursive: true }); await cp(input.source, target, { recursive: true, errorOnExist: true, force: false }) }
    for (const input of fileInputs) { const target = join(stage, input.target); await mkdir(dirname(target), { recursive: true }); await writeFile(target, await readFile(input.source), { flag: 'wx' }) }
    const packageManagerTarget = join(stage,contract.paths.pnpm[1])
    await mkdir(packageManagerTarget,{recursive:true})
    for (const name of ['bin','dist','package.json','LICENSE']) await cp(join(pnpmSource,name),join(packageManagerTarget,name),{recursive:true,errorOnExist:true,force:false})
    const sdkTarget = join(stage, contract.paths.sdk[1])
    await mkdir(sdkTarget, { recursive: true })
    await cp(join(sdkSource, 'node_modules'), join(sdkTarget, 'node_modules'), { recursive: true, force: false, errorOnExist: true })
    const sharedPackage = await json(join(source, 'integrations/message-mcp/package.json'))
    sharedPackage.name = 'forge-shared-mcp-sdk'; delete sharedPackage.scripts
    const sharedLock = structuredClone(lock); sharedLock.name = sharedPackage.name; sharedLock.packages[''].name = sharedPackage.name
    await writeFile(join(sdkTarget, 'package.json'), JSON.stringify(sharedPackage, null, 2) + '\n')
    await writeFile(join(sdkTarget, 'package-lock.json'), JSON.stringify(sharedLock, null, 2) + '\n')
    // Message package uses the managed SDK via an explicit launcher argument; no unrelated-package lookup.
    const directories = ['extensions/installed', 'extensions/sources', 'data', 'workspaces/default', 'workspaces/scenes', 'workspaces/projects', 'runtime/packages/skills', 'runtime/packages/plugins']
    for (const directory of directories) await mkdir(join(stage, directory), { recursive: true })
    await writeFile(join(stage, 'DSH-Forge.exe'), exeBytes, { flag: 'wx' })
    await writeFile(join(stage, 'layout.json'), JSON.stringify({ layoutVersion: 2, roots: contract.roots }, null, 2) + '\n')
    const app = join(stage, 'runtime/app'); await mkdir(join(app, 'licenses'), { recursive: true })
    for (const [origin, name] of licenses) {
      await writeFile(join(app, 'licenses', name), await readFile(origin))
    }
    await writeFile(join(app, 'frontend-package-lock.json'), await readFile(join(source, 'package-lock.json')))
    await writeFile(join(app, 'factory-packages.json'), JSON.stringify(factory, null, 2) + '\n')
    const node = '../../runtime/platform/node/node.exe'
    const server = (name, args = []) => ({ command: node, args: [`../../runtime/services/${name}/server.mjs`, '--root', '../..', '--sdk', '../../runtime/services/mcp-sdk/package.json', ...args], cwd: '.', transport: 'stdio' })
    const servers = { 'forge-creative': server('creative'), 'forge-desktop': server('desktop') }
    for (const channel of ['wechat', 'qq']) servers[`forge-${channel}`] = { command: node, args: ['--experimental-strip-types', `../../${message}/integrations/message-mcp/server.mjs`, '--channel', channel, '--policy', '../../data/config/message-mcp/policies.json', '--sdk', '../../runtime/services/mcp-sdk/package.json'], cwd: '.', transport: 'stdio' }
    await writeFile(join(app, 'mcp-servers.template.json'), JSON.stringify({ note: 'Operator installation only; does not enable abilities or overwrite engine profile.', workspace: 'workspaces/default', servers }, null, 2) + '\n')
    await writeFile(join(stage, '使用说明.md'), '# DSH Forge\n\n启动DSH-Forge.exe。runtime存放程序与依赖；extensions存放实例扩展与自定义源码；data保存会话、配置、记忆和登录资料；workspaces存放工作资料与AI作品。\n\n首次连接Harness自动登记并启用工作日报、周报、月报、报告技能插件和随附MCP；后续增删、修改、启停均在Harness管理，程序不会覆盖。pnpm随包提供，启动不依赖系统Python或pnpm。MCP服务登记不代表开启桌面或消息采集权限，既有隔离策略继续生效。旧实例缺组件会显示待处理，不写入无效配置。\n\n不要手动移动旧版data或修改layout.json切换布局。旧实例需完成一致备份和隔离迁移验证。离线操作员安装器仍可手动登记MCP，但不应在引擎运行时编辑profile；日常使用由自动首次登记负责。外部Blender位置由本机配置指定。\n')
    const files = []
    async function inventory(folder) {
      for (const item of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, item.name)
        if (item.isDirectory()) await inventory(path)
        else { const bytes = await readFile(path); files.push({ path: relative(stage, path).split(sep).join('/'), bytes: bytes.length, sha256: digest(bytes) }) }
      }
    }
    await inventory(stage)
    files.sort((a, b) => a.path.localeCompare(b.path))
    const manifest = { product: 'DSH Forge', version: (await json(join(source, 'package.json'))).version, layoutVersion: 2, createdAt: new Date().toISOString(), executable: receipt, roots: contract.roots, engineVersion: engine.version, sdkVersion: sdk.version, sharedSdk: contract.paths.sdk[1], sdkProvenance: { source: 'forge-message-mcp pinned dependency lock', lockSha256: digest(expectedLock), license: 'MIT', consumers: ['forge-creative', 'forge-desktop', 'forge-wechat', 'forge-qq'] }, instanceDataIncluded: false, files }
    await writeFile(join(app, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    if (await exists(destination)) throw new Error('DESTINATION_APPEARED')
    await rename(stage, destination)
    return { ...preflight, files: files.length, destination, manifest: 'runtime/app/release-manifest.json' }
  } catch (error) {
    // Preserve this uniquely named staging directory for inspection/recovery. Never erase a broad tree.
    error.message += `;STAGING_PRESERVED:${stage}`
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { 'runtime-source': { type: 'string' }, executable: { type: 'string' }, destination: { type: 'string' }, 'sdk-source': { type: 'string' }, 'pnpm-source': { type: 'string' }, 'tools-root': { type: 'string' }, 'check-only': { type: 'boolean' }, 'write-executable-receipt': { type: 'boolean' } } })
  const result = values['write-executable-receipt'] ? await executableReceipt(resolve(values.executable)) : await packageLayout({ runtimeSource: values['runtime-source'], executable: values.executable, destination: values.destination, sdkSource: values['sdk-source'], pnpmSource: values['pnpm-source'], toolsRoot: values['tools-root'], checkOnly: values['check-only'] })
  // Windows PowerShell 5.1 can decode native stdout using an ANSI code page.
  // Keep the machine protocol ASCII; JSON decoding restores Unicode paths.
  console.log(JSON.stringify(result).replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`))
}
