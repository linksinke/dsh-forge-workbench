/** Pinned distribution tool preparation. Never installs into a running instance. */
import { access, readFile, writeFile, mkdir, mkdtemp, rename } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { toolsRoot as defaultToolsRoot } from './build-layout.mjs'
import { layout } from '../integrations/portable-layout.mjs'

const lockRoot = fileURLToPath(new URL('../integrations/build-tools/pnpm/', import.meta.url))
const exists = path => access(path).then(() => true, () => false)
export async function validatePnpm(folder) {
  let manifest
  try { manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8')) }
  catch { throw new Error(`PNPM_SOURCE_MISSING: ${folder}; 运行 node scripts/prepare-pnpm.mjs --prepare，或传入 -PnpmSource 指定 pnpm 11.25.0 包目录。`) }
  if (manifest.name !== 'pnpm' || manifest.version !== '11.25.0' || manifest.bin?.pnpm !== 'bin/pnpm.mjs' || manifest.license !== 'MIT') throw new Error(`PNPM_SOURCE_VERSION_MISMATCH: ${folder}; 需要 pnpm 11.25.0/MIT。`)
  for (const file of ['bin/pnpm.mjs', 'dist/pnpm.mjs', 'LICENSE']) if (!await exists(join(folder, file))) throw new Error(`PNPM_SOURCE_INCOMPLETE: ${join(folder, file)}`)
  return resolve(folder)
}
export async function resolvePnpm({ explicit, runtimePath, runtimeSource, toolsRoot = defaultToolsRoot, prepare = false } = {}) {
  if (explicit) return validatePnpm(resolve(explicit))
  if (runtimeSource) runtimePath = layout(resolve(runtimeSource)).path('pnpm')
  if (runtimePath && await exists(runtimePath)) return validatePnpm(runtimePath)
  const target = join(resolve(toolsRoot), 'pnpm-11.25.0'), folder = join(target, 'node_modules/pnpm')
  if (await exists(target)) return validatePnpm(folder)
  if (!prepare) throw new Error(`PNPM_NOT_PREPARED: ${target}; 先运行 node scripts/prepare-pnpm.mjs --prepare，或使用正常打包入口自动准备；离线可指定 -PnpmSource。`)
  await mkdir(dirname(target), { recursive: true })
  const stage = await mkdtemp(`${target}.partial-`)
  for (const name of ['package.json', 'package-lock.json']) await writeFile(join(stage, name), await readFile(join(lockRoot, name)), { flag: 'wx' })
  const npm = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  if (!await exists(npm)) throw new Error(`NPM_FOR_PNPM_PREPARATION_MISSING: ${npm}; 可使用完整 Node 发行包或指定 -PnpmSource。`)
  // npm ci verifies the committed SHA512, runs no scripts, and does not resolve latest.
  const code = await new Promise((accept, reject) => {
    const child = spawn(process.execPath, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', '--cache', join(resolve(toolsRoot), 'npm-cache')], { cwd: stage, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-4000) })
    child.once('error', reject)
    child.once('close', status => status === 0 ? accept(status) : reject(new Error(`PNPM_PREPARATION_FAILED: ${errors}; STAGING_PRESERVED:${stage}`)))
  })
  if (code !== 0) throw new Error('PNPM_PREPARATION_FAILED')
  await validatePnpm(join(stage, 'node_modules/pnpm'))
  try { await rename(stage, target) }
  catch (error) { if (!await exists(target)) throw error; await validatePnpm(folder) }
  return validatePnpm(folder)
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { prepare: { type: 'boolean' }, json: { type: 'boolean' }, source: { type: 'string' }, 'runtime-path': { type: 'string' }, 'runtime-source': { type: 'string' }, 'tools-root': { type: 'string' } } })
  const result = await resolvePnpm({ explicit: values.source, runtimePath: values['runtime-path'], runtimeSource: values['runtime-source'], toolsRoot: values['tools-root'], prepare: values.prepare })
  console.log(values.json ? JSON.stringify(result).replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`) : result)
}
