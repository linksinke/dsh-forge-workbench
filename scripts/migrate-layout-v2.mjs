import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, lstat, mkdir, open, readFile, readdir, realpath, rename, stat, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { contract } from '../integrations/portable-layout.mjs'

const source = fileURLToPath(new URL('..', import.meta.url))
const sqliteNames = new Set(['workbench.sqlite', 'workbench.sqlite-wal', 'workbench.sqlite-shm'])
const migrations = [
  ['data/engine', 'data/engine', 'persistent'],
  ['data/webview', 'data/profiles/webview', 'sensitive-profile'],
  ['data/browser/profiles', 'data/profiles/browser', 'sensitive-profile'],
  ['data/browser/traces', 'data/logs/browser', 'diagnostic'],
  ['data/browser/downloads', 'data/cache/downloads/browser', 'unclassified-download'],
  ['data/creative/jobs', `${contract.paths['creative-state'][1]}/jobs`, 'persistent'],
  ['data/local-mcp', 'data/config/local-mcp', 'configuration'],
  ['data/message-mcp', 'data/config/message-mcp', 'configuration'],
  ['data/home', 'data/compat-home', 'persistent-unknown'],
  ['data/tmp/node-compile-cache', 'data/cache/node/compile', 'rebuildable-cache'],
  ['data/tmp/npm-cache', 'data/cache/node/npm', 'rebuildable-cache'],
  ['data/logs', 'data/logs', 'diagnostic'],
  ['data/backups', 'data/backups/layout-v1', 'backup'],
  ['extensions', 'data/extensions/sources/layout-v1', 'source-asset'],
  ['程序工作区', 'work/default', 'work-asset'],
  ['场景工作区', 'work/scenes', 'work-asset'],
  ['研发线', 'work/projects/研发线', 'work-asset'],
]

const toSlash = value => value.split(sep).join('/')
const exists = async path => access(path).then(() => true, () => false)
const contained = (root, target) => {
  const rel = relative(root, target)
  return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
const sha256 = async path => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function assertPlainTree(root) {
  if (!await exists(root)) return
  const info = await lstat(root)
  if (info.isSymbolicLink()) throw new Error(`LINK_REJECTED:${root}`)
  if (!info.isDirectory() && !info.isFile()) throw new Error(`SPECIAL_FILE_REJECTED:${root}`)
  if (info.isDirectory()) for (const entry of await readdir(root)) await assertPlainTree(join(root, entry))
}

async function enumerate(root) {
  if (!await exists(root)) return []
  const info = await lstat(root)
  if (info.isSymbolicLink()) throw new Error(`LINK_REJECTED:${root}`)
  if (info.isFile()) return [{ path: root, size: info.size }]
  if (!info.isDirectory()) throw new Error(`SPECIAL_FILE_REJECTED:${root}`)
  const files = []
  for (const entry of await readdir(root)) files.push(...await enumerate(join(root, entry)))
  return files
}

async function copyVerified(origin, target, record) {
  const parent = dirname(target)
  await mkdir(parent, { recursive: true })
  const handle = await open(target, 'wx')
  await handle.close()
  const hash = createHash('sha256')
  try {
    await pipeline(createReadStream(origin).on('data', chunk => hash.update(chunk)), createWriteStream(target, { flags: 'r+' }))
    const sourceHash = hash.digest('hex')
    const targetHash = await sha256(target)
    if (sourceHash !== targetHash) throw new Error(`COPY_HASH_MISMATCH:${origin}`)
    const info = await stat(origin)
    await utimes(target, info.atime, info.mtime)
    record.files.push({ source: toSlash(relative(record.sourceRoot, origin)), target: toSlash(relative(record.candidateRoot, target)), bytes: info.size, sha256: sourceHash })
    record.bytes += info.size
  } catch (error) {
    throw new Error(`${error.message};PARTIAL_FILE_PRESERVED:${target}`)
  }
}

async function copyTree(origin, target, record) {
  if (!await exists(origin)) return
  const info = await lstat(origin)
  if (info.isSymbolicLink()) throw new Error(`LINK_REJECTED:${origin}`)
  if (info.isFile()) return copyVerified(origin, target, record)
  if (!info.isDirectory()) throw new Error(`SPECIAL_FILE_REJECTED:${origin}`)
  await mkdir(target, { recursive: true })
  for (const entry of await readdir(origin)) await copyTree(join(origin, entry), join(target, entry), record)
}

function processCheck(rootPaths) {
  if (process.platform !== 'win32') return []
  const literals = rootPaths.map(path => `'${path.replaceAll("'", "''")}'`).join(',')
  const command = `$roots=@(${literals});@(Get-CimInstance Win32_Process|Where-Object{$p=$_.ExecutablePath;$p -and @($roots|Where-Object{$p.StartsWith($_,[StringComparison]::OrdinalIgnoreCase)}).Count -gt 0}|Select-Object ProcessId,Name,ExecutablePath)|ConvertTo-Json -Compress`
  const encoded = Buffer.from(command, 'utf16le').toString('base64')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`PROCESS_CHECK_FAILED:${result.stderr.trim()}`)
  const text = result.stdout.trim()
  if (!text) return []
  const value = JSON.parse(text)
  return Array.isArray(value) ? value : [value]
}

function runSqliteBackup(python, origin, target) {
  const code = [
    'import sqlite3,sys',
    'src,dst=sys.argv[1:3]',
    "source=sqlite3.connect('file:'+src.replace('\\\\','/')+'?mode=ro',uri=True)",
    'target=sqlite3.connect(dst)',
    'source.backup(target)',
    "row=target.execute('pragma integrity_check').fetchone()",
    'target.close();source.close()',
    "assert row and row[0]=='ok',row",
  ].join(';')
  const result = spawnSync(python, ['-B', '-c', code, origin, target], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`SQLITE_BACKUP_FAILED:${result.stderr.trim() || result.stdout.trim()}`)
}

async function preflight(sourceRoot, candidateRoot) {
  sourceRoot = await realpath(resolve(sourceRoot))
  candidateRoot = await realpath(resolve(candidateRoot))
  if (sourceRoot === candidateRoot || contained(sourceRoot, candidateRoot) || contained(candidateRoot, sourceRoot)) throw new Error('ROOTS_MUST_BE_SEPARATE')
  if (await exists(join(sourceRoot, 'layout.json'))) throw new Error('SOURCE_MUST_BE_LAYOUT_V1')
  if (!await exists(join(sourceRoot, 'DSH-Forge.exe'))) throw new Error('SOURCE_EXECUTABLE_MISSING')
  const marker = JSON.parse((await readFile(join(candidateRoot, 'layout.json'), 'utf8')).replace(/^\uFEFF/, ''))
  if (marker.layoutVersion !== 2 || JSON.stringify(marker.roots) !== JSON.stringify(contract.roots)) throw new Error('CANDIDATE_LAYOUT_INVALID')
  for (const required of ['DSH-Forge.exe', 'app', 'data', 'work']) if (!await exists(join(candidateRoot, required))) throw new Error(`CANDIDATE_COMPONENT_MISSING:${required}`)
  const occupied = processCheck([sourceRoot, candidateRoot])
  if (occupied.length) throw new Error(`INSTANCE_IN_USE:${JSON.stringify(occupied)}`)
  for (const name of ['data', 'work']) {
    const files = await enumerate(join(candidateRoot, name))
    if (files.length) throw new Error(`CANDIDATE_INSTANCE_DATA_NOT_EMPTY:${name}`)
  }
  await assertPlainTree(join(sourceRoot, 'data'))
  await assertPlainTree(join(sourceRoot, 'extensions'))
  return { sourceRoot, candidateRoot }
}

function claimed(relativePath) {
  return migrations.some(([origin]) => relativePath === origin || relativePath.startsWith(`${origin}/`) || origin.startsWith(`${relativePath}/`))
}

async function buildPlan(sourceRoot, candidateRoot, migrationId) {
  const plan = migrations.map(([from, to, classification]) => ({ from, to, classification }))
  const app = join(sourceRoot, 'data/app')
  if (await exists(app)) {
    for (const name of await readdir(app)) if (!sqliteNames.has(name)) plan.push({ from: `data/app/${name}`, to: `data/config/app/${name}`, classification: 'configuration' })
  }
  const creative = join(sourceRoot, 'data/creative')
  if (await exists(creative)) {
    for (const name of await readdir(creative)) if (name !== 'jobs') plan.push({ from: `data/creative/${name}`, to: `data/config/creative/${name}`, classification: 'configuration' })
  }
  const data = join(sourceRoot, 'data')
  if (await exists(data)) {
    for (const top of await readdir(data)) {
      const path = `data/${top}`
      if (!claimed(path) && top !== 'app' && top !== 'creative') plan.push({ from: path, to: `data/backups/${migrationId}/unclassified/${path}`, classification: 'unclassified-preserved' })
    }
  }
  const temporary = join(sourceRoot, 'data/tmp')
  if (await exists(temporary)) {
    for (const name of await readdir(temporary)) if (!['node-compile-cache', 'npm-cache'].includes(name)) plan.push({ from: `data/tmp/${name}`, to: `data/backups/${migrationId}/unclassified/data/tmp/${name}`, classification: 'inactive-temporary-preserved' })
  }
  for (const container of ['data/browser', 'data/creative']) {
    if (!await exists(join(sourceRoot, container))) continue
    for (const name of await readdir(join(sourceRoot, container))) {
      const path = `${container}/${name}`
      if (!claimed(path) && !(container === 'data/creative' && name !== 'jobs')) plan.push({ from: path, to: `data/backups/${migrationId}/unclassified/${path}`, classification: 'unclassified-preserved' })
    }
  }
  const unique = new Map(plan.map(item => [item.from, item]))
  const resolved = []
  for (const item of unique.values()) {
    const origin = resolve(sourceRoot, item.from)
    const target = resolve(candidateRoot, item.to)
    if (!contained(sourceRoot, origin) || !contained(candidateRoot, target)) throw new Error(`PLAN_PATH_INVALID:${item.from}`)
    if (!await exists(origin)) continue
    const files = await enumerate(origin)
    resolved.push({ ...item, files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0) })
  }
  return resolved
}

async function verifyUnchanged(record) {
  for (const item of record.files) {
    const current = await sha256(join(record.sourceRoot, item.source))
    if (current !== item.sha256) throw new Error(`SOURCE_CHANGED_DURING_MIGRATION:${item.source}`)
  }
  for (const item of record.sqliteSources) {
    if (!item.verifyUnchanged) continue
    if (await sha256(join(record.sourceRoot, item.path)) !== item.sha256) throw new Error(`SQLITE_SOURCE_CHANGED_DURING_MIGRATION:${item.path}`)
  }
}

async function renameWithRetry(origin, target) {
  let error
  for (let attempt = 0; attempt < 8; attempt++) {
    try { await rename(origin, target); return }
    catch (cause) {
      error = cause
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(cause.code)) throw cause
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  throw error
}

export async function activateVerified({ sourceRoot, candidateRoot, ledger, backupRoot }) {
  sourceRoot = await realpath(resolve(sourceRoot)); candidateRoot = await realpath(resolve(candidateRoot))
  if (basename(sourceRoot).toLowerCase() !== 'release') throw new Error('ACTIVATION_SOURCE_MUST_BE_RELEASE')
  if (processCheck([sourceRoot, candidateRoot]).length) throw new Error('INSTANCE_IN_USE')
  const record = JSON.parse(await readFile(resolve(ledger), 'utf8'))
  if (record.status !== 'verified' || record.sourceRoot !== sourceRoot || record.candidateRoot !== candidateRoot) throw new Error('MIGRATION_LEDGER_MISMATCH')
  await verifyUnchanged(record)
  for (const item of record.files) {
    if (await sha256(join(candidateRoot, item.target)) !== item.sha256) throw new Error(`CANDIDATE_CHANGED_AFTER_MIGRATION:${item.target}`)
  }
  if (record.sqlite && await sha256(join(candidateRoot, record.sqlite.target)) !== record.sqlite.sha256) throw new Error('CANDIDATE_SQLITE_CHANGED_AFTER_MIGRATION')
  if (processCheck([sourceRoot, candidateRoot]).length) throw new Error('INSTANCE_STARTED_DURING_ACTIVATION_CHECK')
  backupRoot = backupRoot ? resolve(backupRoot) : join(dirname(sourceRoot), `release-v1-backup-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`)
  if (await exists(backupRoot)) throw new Error(`BACKUP_DESTINATION_EXISTS:${backupRoot}`)
  await renameWithRetry(sourceRoot, backupRoot)
  try {
    await renameWithRetry(candidateRoot, sourceRoot)
  } catch (error) {
    await renameWithRetry(backupRoot, sourceRoot)
    throw new Error(`ACTIVATION_FAILED_AND_SOURCE_RESTORED:${error.message}`)
  }
  const finalLedger = join(sourceRoot, relative(candidateRoot, resolve(ledger)))
  record.status = 'activated'
  record.activation = { activatedAt: new Date().toISOString(), releaseRoot: sourceRoot, rollbackRoot: backupRoot }
  await writeFile(finalLedger, JSON.stringify(record, null, 2) + '\n')
  return { layoutVersion: 2, status: 'activated', releaseRoot: sourceRoot, rollbackRoot: backupRoot, ledger: finalLedger, verifiedFiles: record.files.length, verifiedBytes: record.bytes }
}

export async function finalizeActivationLedger({ releaseRoot, rollbackRoot, ledger }) {
  releaseRoot = await realpath(resolve(releaseRoot)); rollbackRoot = await realpath(resolve(rollbackRoot)); ledger = resolve(ledger)
  if (!contained(releaseRoot, ledger) || !await exists(join(releaseRoot, 'layout.json')) || await exists(join(rollbackRoot, 'layout.json'))) throw new Error('ACTIVATION_STATE_INVALID')
  const record = JSON.parse(await readFile(ledger, 'utf8'))
  if (!['verified', 'activated'].includes(record.status) || record.sourceRoot !== releaseRoot) throw new Error('MIGRATION_LEDGER_MISMATCH')
  record.status = 'activated'
  record.activation = { activatedAt: new Date().toISOString(), releaseRoot, rollbackRoot }
  await writeFile(ledger, JSON.stringify(record, null, 2) + '\n')
  return { status: record.status, ledger, releaseRoot, rollbackRoot }
}

export async function migrateLayout({ sourceRoot, candidateRoot, python, execute = false, activate = false, backupRoot }) {
  const checked = await preflight(sourceRoot, candidateRoot)
  sourceRoot = checked.sourceRoot; candidateRoot = checked.candidateRoot
  const migrationId = `layout-v1-${new Date().toISOString().replaceAll(':', '').replaceAll('.', '')}-${randomUUID().slice(0, 8)}`
  const plan = await buildPlan(sourceRoot, candidateRoot, migrationId)
  const sqlite = join(sourceRoot, 'data/app/workbench.sqlite')
  const summary = { layoutVersion: 2, sourceRoot, candidateRoot, migrationId, execute, activate, plan, plannedFiles: plan.reduce((sum, item) => sum + item.files, 0), plannedBytes: plan.reduce((sum, item) => sum + item.bytes, 0), sqlite: await exists(sqlite) }
  if (!execute) return summary
  if (activate && basename(sourceRoot).toLowerCase() !== 'release') throw new Error('ACTIVATION_SOURCE_MUST_BE_RELEASE')
  const record = { ...summary, startedAt: new Date().toISOString(), files: [], bytes: 0, sqliteSources: [], status: 'copying' }
  for (const item of plan) await copyTree(join(sourceRoot, item.from), join(candidateRoot, item.to), record)
  if (await exists(sqlite)) {
    if (!python) throw new Error('PYTHON_REQUIRED_FOR_SQLITE_BACKUP')
    for (const name of sqliteNames) {
      const path = join(sourceRoot, 'data/app', name)
      if (await exists(path)) record.sqliteSources.push({ path: toSlash(relative(sourceRoot, path)), sha256: await sha256(path), verifyUnchanged: name !== 'workbench.sqlite-shm' })
    }
    const target = join(candidateRoot, contract.paths.state[1], 'workbench.sqlite')
    await mkdir(dirname(target), { recursive: true })
    runSqliteBackup(resolve(python), sqlite, target)
    record.sqlite = { target: toSlash(relative(candidateRoot, target)), bytes: (await stat(target)).size, sha256: await sha256(target), integrityCheck: 'ok', method: 'sqlite3.backup' }
  }
  await verifyUnchanged(record)
  if (processCheck([sourceRoot, candidateRoot]).length) throw new Error('INSTANCE_STARTED_DURING_MIGRATION')
  record.status = 'verified'
  record.completedAt = new Date().toISOString()
  const ledger = join(candidateRoot, `data/backups/${migrationId}/migration-ledger.json`)
  await mkdir(dirname(ledger), { recursive: true })
  await writeFile(ledger, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' })
  if (!activate) return { ...summary, copiedFiles: record.files.length, copiedBytes: record.bytes, ledger, status: record.status }
  backupRoot = backupRoot ? resolve(backupRoot) : join(dirname(sourceRoot), `release-v1-backup-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`)
  if (await exists(backupRoot)) throw new Error(`BACKUP_DESTINATION_EXISTS:${backupRoot}`)
  await renameWithRetry(sourceRoot, backupRoot)
  try {
    await renameWithRetry(candidateRoot, sourceRoot)
  } catch (error) {
    await renameWithRetry(backupRoot, sourceRoot)
    throw new Error(`ACTIVATION_FAILED_AND_SOURCE_RESTORED:${error.message}`)
  }
  const finalLedger = join(sourceRoot, relative(candidateRoot, ledger))
  record.status = 'activated'
  record.activation = { activatedAt: new Date().toISOString(), releaseRoot: sourceRoot, rollbackRoot: backupRoot }
  await writeFile(finalLedger, JSON.stringify(record, null, 2) + '\n')
  return { ...summary, copiedFiles: record.files.length, copiedBytes: record.bytes, ledger: finalLedger, status: 'activated', releaseRoot: sourceRoot, rollbackRoot: backupRoot }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { source: { type: 'string' }, candidate: { type: 'string' }, python: { type: 'string' }, execute: { type: 'boolean' }, activate: { type: 'boolean' }, 'activate-verified': { type: 'boolean' }, ledger: { type: 'string' }, backup: { type: 'string' } } })
  if (!values.source || !values.candidate) throw new Error('USAGE: --source <layout-v1 release> --candidate <empty layout-v2 candidate> [--python <python.exe>] [--execute] [--activate]')
  if (values.activate && !values.execute) throw new Error('ACTIVATE_REQUIRES_EXECUTE')
  if (values['activate-verified'] && (!values.ledger || values.execute || values.activate)) throw new Error('ACTIVATE_VERIFIED_REQUIRES_LEDGER_ONLY')
  const result = values['activate-verified']
    ? await activateVerified({ sourceRoot: values.source, candidateRoot: values.candidate, ledger: values.ledger, backupRoot: values.backup })
    : await migrateLayout({ sourceRoot: values.source, candidateRoot: values.candidate, python: values.python, execute: values.execute, activate: values.activate, backupRoot: values.backup })
  console.log(JSON.stringify(result).replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`))
}
