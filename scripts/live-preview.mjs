/** Managed frontend preview. Never writes the release, original source or runtime data. */
import { lstat, realpath, readFile, writeFile, mkdir, readdir, copyFile, rename, unlink, symlink } from 'node:fs/promises'
import { resolve, join, dirname, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'

const sha = data => createHash('sha256').update(data).digest('hex')
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const absent = async path => { try { return await lstat(path) } catch (e) { if (e.code === 'ENOENT') return; throw e } }
const idOk = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)
const excluded = name => ['.git', 'node_modules', 'target', 'dist', 'build-cache', 'release', '.venv', '__pycache__'].includes(name) || name.startsWith('.env') || /\.(pem|key|pfx|log)$/i.test(name) || ['.npmrc', '.pypirc'].includes(name)
const frontend = name => /^(src|public)\//.test(name) || name === 'index.html'
const publicEnv = 'VITE_DSH_PREVIEW_ROOT=X:/__dsh_forge_live_preview__\nVITE_DSH_WORKSPACE_PATH_KEY=workspace\nVITE_DSH_SCENES_PATH_KEY=scenes\nVITE_DSH_PROJECTS_PATH_KEY=projects\nVITE_DSH_LEGACY_PROJECT_NAMESPACE=研发线\n'

async function noLinks(path) {
  let current = resolve(path)
  for (;;) {
    const info = await absent(current)
    if (info?.isSymbolicLink()) throw Error('PREVIEW_LINK_REJECTED')
    const parent = dirname(current); if (parent === current) break; current = parent
  }
}
function child(base, name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.split('/').some(part => !part || part === '..' || part === '.') || isAbsolute(name)) throw Error('PREVIEW_PATH_INVALID')
  const path = resolve(base, name), rel = relative(base, path)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) throw Error('PREVIEW_PATH_ESCAPE')
  return path
}
async function inventory(root, onlyFrontend = false) {
  const files = {}; let bytes = 0
  async function walk(folder, prefix = '') {
    for (const item of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (excluded(item.name)) continue
      const name = prefix + item.name
      if (onlyFrontend && !prefix && !['src', 'public', 'index.html'].includes(item.name)) continue
      const path = child(root, name); await noLinks(path)
      if (item.isDirectory()) await walk(path, name + '/')
      else if (item.isFile()) {
        const content = await readFile(path); bytes += content.length
        if (content.length > 16 * 1024 * 1024 || bytes > 256 * 1024 * 1024 || Object.keys(files).length >= 20000) throw Error('PREVIEW_SOURCE_LIMIT')
        files[name] = sha(content)
      } else throw Error('PREVIEW_SPECIAL_FILE')
    }
  }
  await noLinks(root); await walk(root); return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
}
async function saveNew(path, value) { await noLinks(path); await writeFile(path, JSON.stringify(value, null, 2), { flag: 'wx' }) }
async function copyInventory(from, to, files) {
  for (const [name, hash] of Object.entries(files)) {
    const path = child(from, name), output = child(to, name)
    await noLinks(path); await noLinks(output)
    const bytes = await readFile(path); if (sha(bytes) !== hash) throw Error('PREVIEW_SOURCE_CHANGED')
    await mkdir(dirname(output), { recursive: true }); await writeFile(output, bytes, { flag: 'wx' })
  }
  if (JSON.stringify(await inventory(from)) !== JSON.stringify(files)) throw Error('PREVIEW_SOURCE_CHANGED')
}
async function runNode(args, cwd) {
  await new Promise((ok, fail) => {
    const process_ = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    // Raw compiler output can contain local content; only bounded status is retained here.
    process_.stdout.resume(); process_.stderr.resume()
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; process_.kill() }, 180000)
    process_.once('error', e => { clearTimeout(timeout); fail(e) })
    process_.once('exit', code => { clearTimeout(timeout); code === 0 && !timedOut ? ok() : fail(Error(timedOut ? 'PREVIEW_CHECK_TIMEOUT' : 'PREVIEW_VALIDATION_FAILED')) })
  })
}
async function dependencies(source, target) {
  // Deliberate, recorded reuse of this application's exact-lock build tools, never extension dependencies.
  if (sha(await readFile(join(source, 'package-lock.json'))) !== sha(await readFile(join(target, 'package-lock.json')))) throw Error('PREVIEW_DEPENDENCY_LOCK_CHANGED')
  const original = join(source, 'node_modules'), installed = join(original, '.package-lock.json')
  await noLinks(original)
  if (!(await absent(installed))) throw Error('PREVIEW_RUN_NPM_CI_IN_SOURCE')
  const lock = await json(join(source, 'package-lock.json')), actual = await json(installed)
  for (const [name, item] of Object.entries(lock.packages || {})) {
    const supports = (list, value) => !list || !list.includes('!' + value) && (!list.some(entry => !entry.startsWith('!')) || list.includes(value))
    if (item.optional && (!supports(item.os, process.platform) || !supports(item.cpu, process.arch))) continue
    if (name && (!actual.packages?.[name] || actual.packages[name].version !== item.version || actual.packages[name].integrity !== item.integrity)) throw Error('PREVIEW_INSTALLED_DEPENDENCIES_MISMATCH')
  }
  await symlink(original, join(target, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  return { source: original, lockSha256: sha(await readFile(join(source, 'package-lock.json'))), installedSha256: sha(await readFile(installed)) }
}
async function checkDependencies(state, source) {
  const dep = state.dependencies
  if (!dep || dep.source !== join(source, 'node_modules') || sha(await readFile(join(source, 'package-lock.json'))) !== dep.lockSha256 || sha(await readFile(join(dep.source, '.package-lock.json'))) !== dep.installedSha256) throw Error('PREVIEW_DEPENDENCIES_CHANGED')
}

export async function livePreview({ project, runId, action, validate = validatePreview }) {
  if (!idOk(runId) || !['prepare', 'status', 'sync', 'rollback'].includes(action)) throw Error('PREVIEW_REQUEST_INVALID')
  const source = await realpath(project.source), build = await realpath(project.build)
  await noLinks(project.source); await noLinks(project.build)
  if (source === build || source.startsWith(build + sep) || build.startsWith(source + sep)) throw Error('PREVIEW_ROOTS_OVERLAP')
  const candidate = join(build, 'development/self-iteration', runId, 'dsh-forge-workbench')
  const base = join(build, 'development/live-preview', runId), preview = join(base, 'source')
  await noLinks(base); await noLinks(candidate)
  const statePath = join(base, 'state.json')
  if (action === 'status' && !(await absent(statePath))) return { prepared: false, directory: base }
  await mkdir(base, { recursive: true }); await noLinks(base)
  const lockPath = join(base, 'operation.lock')
  await saveNew(lockPath, { pid: process.pid, action })
  let transaction
  try {
    if (action === 'prepare' && !(await absent(statePath))) {
      if (await absent(preview)) throw Error('PREVIEW_INCOMPLETE_PREPARATION_PRESERVED')
      const files = await inventory(source)
      await mkdir(preview); await copyInventory(source, preview, files)
      await writeFile(join(preview, '.env.development.local'), publicEnv, { flag: 'wx' })
      const deps = await dependencies(source, preview)
      await saveNew(statePath, { schemaVersion: 1, source, build, runId, files, dependencies: deps, history: [] })
    }
    let state = await json(statePath)
    if (state.schemaVersion !== 1 || state.source !== source || state.build !== build || state.runId !== runId || !Array.isArray(state.history)) throw Error('PREVIEW_BINDING_CHANGED')
    const status = () => ({ prepared: true, directory: base, source: preview, candidate, checkpoints: state.history.map(item => ({ id: item.id, action: item.action, at: item.at, changed: item.changed })), url: 'http://127.0.0.1:1420', nativeRebuildRequired: true })
    if (action === 'prepare' || action === 'status') return status()
    await checkDependencies(state, source)
    const current = await inventory(preview)
    if (JSON.stringify(current) !== JSON.stringify(state.files)) throw Error('PREVIEW_CHANGED_OUTSIDE_WORKFLOW')
    let desired
    if (action === 'sync') {
      const proposed = await inventory(candidate)
      const mustMatch = name => name.startsWith('src-tauri/') || name.startsWith('integrations/') || /^(package(?:-lock)?\.json|tsconfig.*\.json|vite\.config\.[jt]s)$/.test(name)
      const incompatible = [...new Set([...Object.keys(current), ...Object.keys(proposed)])].filter(name => mustMatch(name) && current[name] !== proposed[name])
      if (incompatible.length) throw Error('PREVIEW_NATIVE_OR_CONFIG_REBUILD_REQUIRED:' + incompatible.slice(0, 12).join(','))
      desired = { ...Object.fromEntries(Object.entries(current).filter(([name]) => !frontend(name))), ...Object.fromEntries(Object.entries(proposed).filter(([name]) => frontend(name))) }
      // Preserve the deterministic inventory order used for concurrent-change checks.
      desired = Object.fromEntries(Object.entries(desired).sort(([a], [b]) => a.localeCompare(b)))
    } else {
      const last = state.history.at(-1)
      if (!last) throw Error('PREVIEW_NO_CHECKPOINT')
      const record = await json(join(base, 'checkpoints', last.id, 'transaction.json'))
      if (record.status !== 'complete') throw Error('PREVIEW_INCOMPLETE_TRANSACTION_PRESERVED')
      desired = record.before
    }
    const changed = [...new Set([...Object.keys(current), ...Object.keys(desired)])].filter(name => current[name] !== desired[name]).sort()
    if (!changed.length) return { ...status(), changed: 0 }
    if (changed.some(name => !frontend(name))) throw Error('PREVIEW_NOT_FRONTEND_CHANGE')
    const id = randomUUID(), checkpoint = join(base, 'checkpoints', id), stage = join(checkpoint, 'validated-source')
    await mkdir(checkpoint, { recursive: true }); await mkdir(stage)
    transaction = { schemaVersion: 1, id, action, at: new Date().toISOString(), status: 'preparing', before: current, after: desired, changed }
    await saveNew(join(checkpoint, 'transaction.json'), transaction)
    // Immutable before image plus a full validation tree; unknown files are never mirror-deleted.
    await copyInventory(preview, stage, current)
    for (const name of changed) {
      const saved = child(join(checkpoint, 'before'), name)
      if (current[name]) { await mkdir(dirname(saved), { recursive: true }); await copyFile(child(preview, name), saved) }
      const destination = child(stage, name)
      if (!desired[name]) { await unlink(destination); continue }
      let origin
      if (action === 'sync') origin = child(candidate, name)
      else {
        const last = state.history.at(-1)
        origin = child(join(base, 'checkpoints', last.id, 'before'), name)
      }
      await noLinks(origin); const bytes = await readFile(origin)
      if (sha(bytes) !== desired[name]) throw Error('PREVIEW_SOURCE_CHANGED')
      await mkdir(dirname(destination), { recursive: true }); await writeFile(destination, bytes)
    }
    await writeFile(join(stage, '.env.development.local'), publicEnv, { flag: 'wx' })
    await dependencies(source, stage)
    await validate(stage)
    // Optimistic hashes guard edits made while checks were running.
    const equal = (left, right) => Object.keys(left).length === Object.keys(right).length && Object.entries(left).every(([name, hash]) => right[name] === hash)
    if (!equal(await inventory(preview), current) || action === 'sync' && !equal(await inventory(candidate, true), Object.fromEntries(Object.entries(desired).filter(([name]) => frontend(name))))) throw Error('PREVIEW_CHANGED_DURING_VALIDATION')
    transaction.status = 'applying'
    await writeFile(join(checkpoint, 'transaction.json'), JSON.stringify(transaction, null, 2))
    for (const name of changed) {
      const destination = child(preview, name); await noLinks(destination)
      if (desired[name]) { await mkdir(dirname(destination), { recursive: true }); await copyFile(child(stage, name), destination) }
      else await unlink(destination)
    }
    if (!equal(await inventory(preview), desired)) throw Error('PREVIEW_APPLY_INCOMPLETE')
    transaction.status = 'complete'
    await writeFile(join(checkpoint, 'transaction.json'), JSON.stringify(transaction, null, 2))
    state = { ...state, files: desired, history: [...state.history, { id, action, at: transaction.at, changed: changed.length }] }
    const next = join(base, 'state.next.json'); await saveNew(next, state); await rename(next, statePath)
    return { ...status(), changed: changed.length }
  } finally {
    // Partial mutations are retained and block the next action; no automatic destructive recovery.
    if (!transaction || transaction.status !== 'applying') await unlink(lockPath)
  }
}
export async function validatePreview(directory) {
  await runNode([join(directory, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', join(directory, 'tsconfig.json')], directory)
  await runNode(['--input-type=module', '-e', "import {build} from 'vite';await build({mode:'development',logLevel:'silent',build:{write:false}})"], directory)
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, projectFile, runId] = process.argv.slice(2)
  const heartbeat = setInterval(() => process.stderr.write('[实时预览] 正在复制、校验或同步候选，请稍候…\n'), 10000)
  try { const value = await json(resolve(projectFile)); console.log(JSON.stringify(await livePreview({ action, project: value.binding || value, runId }))) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
  finally { clearInterval(heartbeat) }
}
