import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolvePnpm, validatePnpm } from '../scripts/prepare-pnpm.mjs'

async function fixture(root: string, version = '11.25.0') {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'pnpm', version, license: 'MIT', bin: { pnpm: 'bin/pnpm.mjs' } }))
  for (const name of ['bin/pnpm.mjs', 'dist/pnpm.mjs', 'LICENSE']) {
    await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), 'synthetic only')
  }
}

test('pnpm预检不下载不写入，错误明确给出准备入口', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-pnpm-check-')), toolsRoot = join(root, 'tools')
  await assert.rejects(resolvePnpm({ toolsRoot }), /PNPM_NOT_PREPARED/)
  await assert.rejects(access(toolsRoot))
})

test('明确来源优先且错误不静默回退，缓存复用不需要运行npm', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-pnpm-resolve-')), toolsRoot = join(root, 'tools'), cached = join(toolsRoot, 'pnpm-11.25.0/node_modules/pnpm')
  await fixture(cached)
  assert.equal(await resolvePnpm({ toolsRoot, prepare: true }), cached)
  await assert.rejects(resolvePnpm({ toolsRoot, explicit: join(root, 'missing'), prepare: true }), /PNPM_SOURCE_MISSING/)
  const runtimePath = join(root, 'runtime-pnpm'); await fixture(runtimePath)
  assert.equal(await resolvePnpm({ toolsRoot, runtimePath }), runtimePath)
  await fixture(runtimePath, '11.24.0')
  await assert.rejects(resolvePnpm({ toolsRoot, runtimePath }), /VERSION_MISMATCH/)
})

test('pnpm固定版本和ESM分发入口完整性校验', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-pnpm-incomplete-'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'pnpm', version: '11.25.0', license: 'MIT', bin: { pnpm: 'bin/pnpm.mjs' } }))
  await assert.rejects(validatePnpm(root), /PNPM_SOURCE_INCOMPLETE/)
  await fixture(root)
  assert.equal(await validatePnpm(root), root)
})
