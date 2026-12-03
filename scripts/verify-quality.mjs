/** Source-only gate. Never starts an engine, reads user data or writes dist/release. */
import { spawnSync } from 'node:child_process'
import { readdir, mkdir, writeFile, readFile } from 'node:fs/promises'
import { resolve, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const destination = resolve(root, '../dsh-forge-workbench-design/分析/证据', `质量回归-${stamp}`)
await mkdir(destination, { recursive: true })
const report = { at: new Date().toISOString(), sourceOnly: true, nativeBuild: false, package: false, checks: {} }

async function sourceFingerprint() {
  const names = ['AGENTS.md', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json']
  async function walk(directory) {
    for (const item of await readdir(resolve(root, directory), { withFileTypes: true })) {
      const name = `${directory}/${item.name}`
      if (item.isDirectory()) await walk(name)
      else if (item.isFile()) names.push(name)
    }
  }
  for (const folder of ['src', 'tests', 'scripts', 'src-tauri/src', 'src-tauri/capabilities', 'src-tauri/permissions']) await walk(folder)
  const files = {}
  for (const name of names.sort()) files[name] = createHash('sha256').update(await readFile(resolve(root, name))).digest('hex')
  return files
}
const before = await sourceFingerprint()

async function run(name, args) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  await writeFile(resolve(destination, `${name}.log`), `${result.stdout || ''}${result.stderr || ''}`)
  report.checks[name] = { passed: result.status === 0 && !result.error, exitCode: result.status, signal: result.signal }
  if (name === 'tests') {
    for (const key of ['tests', 'pass', 'fail', 'skipped']) {
      const value = result.stdout?.match(new RegExp(`^# ${key} (\\d+)`, 'm'))
      if (value) report.checks[name][key] = Number(value[1])
    }
  }
}

await run('typecheck', ['node_modules/typescript/bin/tsc', '--noEmit'])
const files = (await readdir(resolve(root, 'tests'))).filter(name => name.endsWith('.test.ts')).sort()
await run('tests', ['--experimental-strip-types', '--test-reporter=tap', '--test', ...files.map(name => `tests/${name}`)])

if (process.argv.includes('--bundle')) {
  try {
    const { build } = await import('vite')
    const warnings = []
    const result = await build({ root, logLevel: 'silent', build: { write: false, reportCompressedSize: false,
      rollupOptions: { onwarn(warning) { warnings.push({ code: warning.code, message: warning.message }) } } } })
    const files = (Array.isArray(result) ? result : [result]).flatMap(item => item.output).map(file => {
      const buffer = Buffer.from(file.type === 'chunk' ? file.code : file.source)
      return { file: file.fileName, entry: Boolean(file.isEntry), bytes: buffer.length, gzipBytes: gzipSync(buffer).length, hasSourceMap: Boolean(file.map) || buffer.includes('sourceMappingURL=') }
    })
    report.checks.bundle = { passed: true, write: false, files, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0), warnings }
  } catch {
    // Do not persist arbitrary exception bodies that may contain local paths.
    report.checks.bundle = { passed: false, write: false, error: 'in_memory_build_failed' }
  }
}

const after = await sourceFingerprint()
const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name => before[name] !== after[name])
report.checks.sourceStability = { passed: changed.length === 0, changed }
report.sourceFingerprint = createHash('sha256').update(JSON.stringify(after)).digest('hex')
report.sourceFiles = after
report.passed = Object.values(report.checks).every(check => check.passed)
await writeFile(resolve(destination, 'result.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify({ ...report, sourceFiles: undefined, evidence: relative(root, destination) }, null, 2))
if (!report.passed) process.exitCode = 1
