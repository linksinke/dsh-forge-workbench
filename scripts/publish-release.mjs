/** Replace program assets in the fixed release, preserving instance data/work. */
import { lstat, mkdir, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { eachFile, packageLayout, runPackageCli } from './package-layout-v2.mjs'
import { contract } from '../integrations/portable-layout.mjs'

const managed = ['app', 'DSH-Forge.exe', 'layout.json', '使用说明.md']
const json = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
async function info(path) { try { return await lstat(path) } catch (error) { if (error.code !== 'ENOENT') throw error; return null } }
async function plainPath(path) {
  for (let current = resolve(path); ; current = dirname(current)) {
    const item = await info(current)
    if (item?.isSymbolicLink()) throw new Error('RELEASE_LINK_REJECTED')
    if (dirname(current) === current) break
  }
}
async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
function validateMarker(marker) {
  if (marker.layoutVersion !== 2 || Object.keys(marker.roots || {}).length !== Object.keys(contract.roots).length || Object.entries(contract.roots).some(([key, value]) => marker.roots[key] !== value)) throw new Error('RELEASE_LAYOUT_V2_REQUIRED')
}
export function checkReleaseProcesses(destination) {
  if (process.platform !== 'win32') return
  const script = '$ErrorActionPreference="Stop"; Import-Module (Join-Path $PSHOME "Modules/CimCmdlets/CimCmdlets.psd1") -ErrorAction Stop; $prefix=$env:FORGE_RELEASE_CHECK_ROOT.TrimEnd([char]92,[char]47)+[IO.Path]::DirectorySeparatorChar; $busy=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) }); if ($busy.Count) { throw "RELEASE_IN_USE: please exit the application and its bundled services" }'
  const result = spawnSync(join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, FORGE_RELEASE_CHECK_ROOT: destination }, encoding: 'utf8', windowsHide: true, timeout: 30000 })
  if (result.status !== 0 || result.error) throw new Error(result.stderr.includes('RELEASE_IN_USE') ? 'RELEASE_IN_USE_EXIT_APP_FIRST' : 'RELEASE_PROCESS_CHECK_FAILED')
}
export async function checkReleaseTarget(destination, checkProcesses = checkReleaseProcesses) {
  destination = resolve(destination)
  if (basename(destination).toLowerCase() !== 'release') throw new Error('FIXED_RELEASE_DIRECTORY_REQUIRED')
  await plainPath(destination)
  const existing = await info(destination)
  if (existing) {
    if (!existing.isDirectory()) throw new Error('RELEASE_DIRECTORY_REQUIRED')
    validateMarker(await json(join(destination, 'layout.json')))
    for (const name of managed) await plainPath(join(destination, name))
    if (!(await info(join(destination, 'app')))?.isDirectory() || !(await info(join(destination, 'DSH-Forge.exe')))?.isFile()) throw new Error('RELEASE_INCOMPLETE_INSPECT_FIRST')
  }
  await checkProcesses(destination)
  return { destination, existing: Boolean(existing) }
}

async function verifyCandidate(stage, onProgress = () => {}) {
  validateMarker(await json(join(stage, 'layout.json')))
  const manifest = await json(join(stage, 'app/meta/release-manifest.json'))
  if (manifest.layoutVersion !== 2 || manifest.instanceDataIncluded !== false || !Array.isArray(manifest.files)) throw new Error('RELEASE_MANIFEST_INVALID')
  const expected = new Set(['app/meta/release-manifest.json'])
  for (const item of manifest.files) {
    if (typeof item.path !== 'string' || isAbsolute(item.path) || item.path.includes('\\') || item.path.includes(':') || item.path.split('/').some(part => !part || part === '.' || part === '..') || !/^(app\/|DSH-Forge\.exe$|layout\.json$|使用说明\.md$)/.test(item.path) || expected.has(item.path)) throw new Error('RELEASE_MANIFEST_PATH_INVALID')
    expected.add(item.path)
  }
  for (const name of ['DSH-Forge.exe', 'layout.json', '使用说明.md']) if (!expected.has(name)) throw new Error('RELEASE_REQUIRED_FILE_MISSING')
  async function inspect(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error('RELEASE_LINK_REJECTED')
      if (entry.isDirectory()) await inspect(path)
      else if (!entry.isFile() || !expected.delete(relative(stage, path).split(sep).join('/'))) throw new Error('RELEASE_UNLISTED_FILE')
    }
  }
  await inspect(stage)
  if (expected.size) throw new Error('RELEASE_REQUIRED_FILE_MISSING')
  let verified = 0
  await eachFile(manifest.files, async item => {
    if (!(await info(join(stage, item.path)))?.isFile() || await digest(join(stage, item.path)) !== item.sha256) throw new Error('RELEASE_FILE_HASH_MISMATCH')
    if (++verified % 1000 === 0) onProgress(`候选复验 ${verified}/${manifest.files.length} 个程序文件`)
  })
  return manifest
}

export async function publishCandidate({ stage, destination }, hooks = {}) {
  stage = resolve(stage); destination = resolve(destination)
  const rel = relative(destination, stage)
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) || destination.startsWith(stage + sep)) throw new Error('RELEASE_STAGE_MUST_BE_SEPARATE')
  const checkProcesses = hooks.checkProcesses || checkReleaseProcesses
  const move = hooks.rename || rename
  const target = await checkReleaseTarget(destination, checkProcesses)
  await plainPath(stage)
  const manifest = await verifyCandidate(stage, hooks.onProgress)
  const parent = dirname(destination)
  const backup = join(parent, 'release-backups', `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`)
  await plainPath(backup)
  await mkdir(backup, { recursive: true })
  const journal = { destination, stage, backup, status: 'prepared', actions: [], instanceDataTouched: false }
  const journalPath = join(backup, 'update.json')
  const save = () => writeFile(journalPath, JSON.stringify(journal, null, 2) + '\n')
  await save()
  const completed = []
  try {
    // Recheck immediately before touching program files. Never terminate processes.
    await checkReleaseTarget(destination, checkProcesses)
    await mkdir(destination, { recursive: true })
    for (const name of managed) {
      const old = join(destination, name), next = join(stage, name), saved = join(backup, name)
      const action = { name, oldSaved: false, newInstalled: false }
      completed.push(action); journal.actions.push(action)
      if (await info(old)) { await move(old, saved); action.oldSaved = true; await save() }
      await move(next, old); action.newInstalled = true; await save()
    }
    // Only empty scaffolds for first installation; existing assets are never copied over.
    if (!target.existing) for (const name of ['data', 'work']) await mkdir(join(destination, name), { recursive: true })
    journal.status = 'complete'; await save()
    return { layoutVersion: 2, destination, manifest: 'app/meta/release-manifest.json', backup, files: manifest.files.length, instanceDataIncluded: false, instanceDataPreserved: true }
  } catch (error) {
    const failures = []
    for (const action of [...completed].reverse()) {
      try {
        if (action.newInstalled) await move(join(destination, action.name), join(stage, action.name))
        if (action.oldSaved) await move(join(backup, action.name), join(destination, action.name))
      } catch { failures.push(action.name) }
    }
    journal.status = failures.length ? 'recovery-required' : 'rolled-back'; journal.recoveryFailures = failures
    await save().catch(() => {})
    throw new Error(`${error.message};${failures.length ? 'RELEASE_RECOVERY_REQUIRED' : 'RELEASE_ROLLED_BACK'};JOURNAL:${journalPath}`)
  }
}

export async function preflightRelease(destination, checkProcesses = checkReleaseProcesses) {
  destination = resolve(destination)
  await checkReleaseTarget(destination, checkProcesses)
  const cache = join(dirname(destination), 'build-cache'), stage = join(cache, 'release-staging'), lock = join(cache, 'release-update.lock')
  const partials = (await readdir(cache).catch(error => { if (error.code === 'ENOENT') return []; throw error })).filter(name => name.startsWith('release-staging.partial-'))
  if (await info(stage) || await info(lock) || partials.length) throw new Error(`RELEASE_PREVIOUS_UPDATE_PENDING_INSPECT_BUILD_CACHE;LOCK:${lock};STAGE:${stage};PARTIALS:${partials.join(',')}`)
  return { destination, cache, stage, lock }
}
export async function publishRelease(options, hooks = {}) {
  const destination = resolve(options.destination)
  const checkProcesses = hooks.checkProcesses || checkReleaseProcesses
  const buildPackage = hooks.packageLayout || packageLayout
  const { cache, stage, lock } = await preflightRelease(destination, checkProcesses)
  await plainPath(cache)
  if (options.checkOnly) return buildPackage({ ...options, destination: stage, checkOnly: true })
  await mkdir(cache, { recursive: true })
  const handle = await open(lock, 'wx')
  let settled = false
  let publishStarted = false
  const ownership = JSON.stringify({ pid: process.pid, destination, stage })
  try {
    await handle.writeFile(ownership)
    await buildPackage({ ...options, destination: stage })
    publishStarted = true
    options.onProgress?.('候选已生成，复验清单与进程占用后切换release（保留data/work）')
    const result = await publishCandidate({ stage, destination }, { checkProcesses, onProgress: options.onProgress })
    // Preserve any remaining empty scaffolds alongside the old program files.
    await rename(stage, join(result.backup, 'staging-remainder'))
    settled = true
    return result
  } finally {
    await handle.close()
    // Preflight failure has not touched release. Do not leave a permanent lock
    // when there is no candidate or program-swap operation to recover.
    // Once publishing starts (or a stage exists), preserve the recovery guard.
    const partials = (await readdir(cache)).filter(name => name.startsWith('release-staging.partial-'))
    if (settled || (!publishStarted && !await info(stage) && !partials.length)) {
      if (await readFile(lock, 'utf8').catch(() => null) === ownership) await unlink(lock)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { 'runtime-source': { type: 'string' }, executable: { type: 'string' }, destination: { type: 'string' }, 'sdk-source': { type: 'string' }, 'pnpm-source': { type: 'string' }, 'tools-root': { type: 'string' }, 'check-only': { type: 'boolean' }, 'preflight-only': { type: 'boolean' } } })
  const result = await runPackageCli(onProgress => values['preflight-only'] ? preflightRelease(values.destination) : publishRelease({ runtimeSource: values['runtime-source'], executable: values.executable, destination: values.destination, sdkSource: values['sdk-source'], pnpmSource: values['pnpm-source'], toolsRoot: values['tools-root'], checkOnly: values['check-only'], onProgress }))
  console.log(JSON.stringify(result).replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`))
}
