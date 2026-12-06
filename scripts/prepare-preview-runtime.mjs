/** Explicit one-time copy of declared program assets. Never copies release data/work. */
import { readFile, writeFile, mkdir, lstat, copyFile } from 'node:fs/promises'
import { resolve, join, dirname, relative, sep, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const [from, to] = process.argv.slice(2).map(value => resolve(value))
if (!from || !to || from === to || to.startsWith(from + sep) || from.startsWith(to + sep)) throw Error('PREVIEW_RUNTIME_ROOT_INVALID')
async function safe(path) {
  for (let at = resolve(path);;) {
    try { if ((await lstat(at)).isSymbolicLink()) throw Error('PREVIEW_RUNTIME_LINK_REJECTED') } catch (e) { if (e.code !== 'ENOENT') throw e }
    const parent = dirname(at); if (parent === at) break; at = parent
  }
}
await safe(from); await safe(to)
const manifest = JSON.parse(await readFile(join(from, 'app/meta/release-manifest.json'), 'utf8'))
let copied = 0, reused = 0
const heartbeat = setInterval(() => console.log(`[开发运行库] 已复制 ${copied}，已复核 ${reused}；不复制用户数据`), 10000)
try {
  for (const file of manifest.files) {
    if (file.path !== 'layout.json' && !file.path.startsWith('app/')) continue
    const source = resolve(from, file.path), destination = resolve(to, file.path)
    for (const [base, path] of [[from, source], [to, destination]]) {
      const rel = relative(base, path)
      if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw Error('PREVIEW_RUNTIME_PATH_ESCAPE')
      await safe(path)
    }
    const content = await readFile(source)
    if (hash(content) !== file.sha256) throw Error('PREVIEW_RUNTIME_SOURCE_CHANGED')
    try {
      const existing = await readFile(destination)
      if (hash(existing) !== file.sha256) throw Error('PREVIEW_RUNTIME_EXISTING_ASSET_CHANGED')
      reused++
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      await mkdir(dirname(destination), { recursive: true }); await writeFile(destination, content, { flag: 'wx' }); copied++
    }
  }
  if (!(await readFile(join(to, 'layout.json'), 'utf8'))) throw Error('PREVIEW_RUNTIME_LAYOUT_REQUIRED')
  console.log(`[开发运行库] 完成，复制 ${copied}，复核 ${reused}。开发数据将独立保存。`)
} finally { clearInterval(heartbeat) }
