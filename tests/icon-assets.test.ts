import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { aiSites } from '../src/features/ai-sites/ai-sites.ts'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('站点图标统一从 public/icons 提供且资源存在', () => {
  assert.equal(existsSync(join(projectRoot, 'public', 'ai-sites')), false)
  for (const site of aiSites) {
    assert.match(site.icon, /^\/icons\/[a-z0-9-]+\.png$/)
    assert.equal(existsSync(join(projectRoot, 'public', `.${site.icon}`)), true, `${site.name} 图标不存在`)
  }
})
