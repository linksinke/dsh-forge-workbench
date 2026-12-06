import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
// @ts-expect-error Standalone migration tool.
import { activateVerified, migrateLayout } from '../scripts/migrate-layout-v2.mjs'
// @ts-expect-error Standalone test-environment resolver.
import { resolveTestPython } from '../scripts/resolve-test-python.mjs'
// @ts-expect-error Shared distribution contract.
import { contract } from '../integrations/portable-layout.mjs'

async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), 'forge-migrate-v2-'))
  const sourceRoot = join(parent, 'release')
  const candidateRoot = join(parent, 'candidate')
  for (const root of [sourceRoot, candidateRoot]) await mkdir(root)
  await writeFile(join(sourceRoot, 'DSH-Forge.exe'), 'layout-v1 synthetic executable')
  await mkdir(join(sourceRoot, 'data/app'), { recursive: true })
  await mkdir(join(sourceRoot, 'data/tmp/dsh-spill-test'), { recursive: true })
  await writeFile(join(sourceRoot, 'data/app/logging-policy.json'), '{"version":1}')
  await mkdir(join(sourceRoot, 'data/creative/jobs'), { recursive: true })
  await writeFile(join(sourceRoot, 'data/creative/jobs/synthetic.json'), '{"id":"synthetic"}')
  await writeFile(join(sourceRoot, 'data/tmp/dsh-spill-test/payload.bin'), 'preserve unknown temporary data')
  await mkdir(join(sourceRoot, '程序工作区'), { recursive: true })
  await writeFile(join(sourceRoot, '程序工作区/草稿.md'), 'synthetic draft')
  await writeFile(join(candidateRoot, 'DSH-Forge.exe'), 'layout-v2 synthetic executable')
  await writeFile(join(candidateRoot, 'layout.json'), JSON.stringify({ layoutVersion: 2, roots: contract.roots }))
  for (const directory of ['app', 'data', 'work']) await mkdir(join(candidateRoot, directory))
  const python = resolveTestPython().executable
  const database = join(sourceRoot, 'data/app/workbench.sqlite')
  const setup = spawnSync(python, ['-B', '-c', "import os,sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('pragma journal_mode=wal');c.execute('pragma wal_autocheckpoint=0');c.execute('create table notes(value text)');c.execute('insert into notes values (?)',('WAL data must survive',));c.commit();os._exit(0)", database], { encoding: 'utf8', windowsHide: true })
  assert.equal(setup.status, 0, setup.stderr)
  await access(`${database}-wal`)
  return { parent, sourceRoot, candidateRoot, python }
}

test('layout-v1迁移先预检，再合并WAL、校验文件并保留未知临时资料', async () => {
  const item = await fixture()
  const preview = await migrateLayout(item)
  assert.equal(preview.execute, false)
  assert.ok(preview.plannedFiles >= 3)
  await assert.rejects(access(join(item.candidateRoot, 'data/config/app/logging-policy.json')))
  const result = await migrateLayout({ ...item, execute: true })
  assert.equal(result.status, 'verified')
  assert.equal(await readFile(join(item.candidateRoot, 'data/state/creative/jobs/synthetic.json'), 'utf8'), '{"id":"synthetic"}')
  assert.equal(await readFile(join(item.candidateRoot, 'work/default/草稿.md'), 'utf8'), 'synthetic draft')
  assert.equal(await readFile(join(item.candidateRoot, 'data/config/app/logging-policy.json'), 'utf8'), '{"version":1}')
  const ledger = JSON.parse(await readFile(result.ledger, 'utf8'))
  assert.equal(ledger.sqlite.integrityCheck, 'ok')
  const query = spawnSync(item.python, ['-B', '-c', "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select value from notes').fetchone()[0])", join(item.candidateRoot, 'data/state/workbench.sqlite')], { encoding: 'utf8', windowsHide: true })
  assert.equal(query.status, 0, query.stderr)
  assert.equal(query.stdout.trim(), 'WAL data must survive')
  const preserved = ledger.files.find((file: { source: string }) => file.source.endsWith('data/tmp/dsh-spill-test/payload.bin'))
  assert.match(preserved.target, /^data\/backups\/layout-v1-/)
  const backupRoot = join(item.parent, 'release-v1-backup')
  const activated = await activateVerified({ sourceRoot: item.sourceRoot, candidateRoot: item.candidateRoot, ledger: result.ledger, backupRoot })
  assert.equal(activated.status, 'activated')
  assert.equal(await readFile(join(item.sourceRoot, 'layout.json'), 'utf8'), JSON.stringify({ layoutVersion: 2, roots: contract.roots }))
  assert.equal(await readFile(join(backupRoot, 'data/app/logging-policy.json'), 'utf8'), '{"version":1}')
})
