import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultSdkSource = join(source, 'integrations/message-mcp')
const expectedVersion = '1.32.2'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
const exists = path => access(path).then(() => true, () => false)

/** Build-time source is separate from the bundled runtime shipped to users. */
export async function validateMcpSdkSource(sdkSource = defaultSdkSource) {
  sdkSource = resolve(sdkSource)
  const expectedLock = await readFile(join(defaultSdkSource, 'package-lock.json'))
  let lockBytes
  try { lockBytes = await readFile(join(sdkSource, 'package-lock.json')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    throw new Error(`SDK_BUILD_SOURCE_MISSING:${sdkSource}; provide the source package and run npm ci --ignore-scripts --prefix "${sdkSource}"; a bundled runtime.mjs is not SDK build source`)
  }
  const lock = JSON.parse(lockBytes)
  const normalize = value => { const copy = structuredClone(value); delete copy.name; if (copy.packages?.['']) delete copy.packages[''].name; return copy }
  if (JSON.stringify(normalize(lock)) !== JSON.stringify(normalize(JSON.parse(expectedLock)))) throw new Error('SDK_LOCK_MISMATCH')
  let sdk
  try {
    sdk = await json(join(sdkSource, 'node_modules/@modelcontextprotocol/sdk/package.json'))
    for (const [name, value] of Object.entries(lock.packages)) {
      if (!name || value.dev || value.optional) continue
      const actual = await json(join(sdkSource, name, 'package.json'))
      if (actual.version !== value.version) throw new Error(`SDK_DEPENDENCY_CLOSURE_MISMATCH:${name}`)
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    throw new Error(`SDK_BUILD_DEPENDENCIES_MISSING:${sdkSource}; run npm ci --ignore-scripts --prefix "${sdkSource}"`)
  }
  if (sdk.name !== '@modelcontextprotocol/sdk' || sdk.version !== expectedVersion) throw new Error('SDK_VERSION_MISMATCH')
  return { sdkSource, expectedLock, lock, lockBytes, sdk }
}

async function packageInventory(sdkSource, lock) {
  const packages = []
  for (const [packagePath, locked] of Object.entries(lock.packages)) {
    if (!packagePath || locked.dev || locked.optional) continue
    const installed = join(sdkSource, packagePath)
    const manifest = await json(join(installed, 'package.json'))
    if (manifest.version !== locked.version) throw new Error(`MCP_RUNTIME_DEPENDENCY_MISMATCH:${packagePath}`)
    const licenseFiles = []
    for (const name of await readdir(installed)) {
      if (/^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(name)) licenseFiles.push(name)
    }
    packages.push({
      name: manifest.name,
      version: manifest.version,
      license: manifest.license || 'UNKNOWN',
      packagePath,
      licenseFiles: licenseFiles.sort(),
    })
  }
  return packages.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`))
}

async function thirdPartyNotices(sdkSource, packages) {
  const sections = ['# Third-party notices', '', 'Generated from the pinned forge-message-mcp production dependency closure.', '']
  for (const pkg of packages) {
    sections.push(`## ${pkg.name}@${pkg.version}`, '', `Declared license: ${pkg.license}`, '')
    if (!pkg.licenseFiles.length) {
      sections.push('No standalone license text was included in the installed package; consult its package metadata and upstream source.', '')
      continue
    }
    for (const name of pkg.licenseFiles) {
      sections.push(`### ${name}`, '', '```text', (await readFile(join(sdkSource, pkg.packagePath, name), 'utf8')).trimEnd(), '```', '')
    }
  }
  return sections.join('\n') + '\n'
}

export async function buildMcpRuntime({ outDir, sdkSource = defaultSdkSource }) {
  outDir = resolve(outDir)
  const validated = await validateMcpSdkSource(sdkSource)
  sdkSource = validated.sdkSource
  const sdkPackage = join(sdkSource, 'node_modules/@modelcontextprotocol/sdk')
  const { lockBytes, lock, sdk } = validated
  const packages = await packageInventory(sdkSource, lock)
  await mkdir(outDir, { recursive: true })
  await build({
    configFile: false,
    root: source,
    publicDir: false,
    logLevel: 'error',
    resolve: { alias: { '@modelcontextprotocol/sdk': join(sdkPackage, 'dist/esm') } },
    build: {
      emptyOutDir: true,
      outDir,
      target: 'node24',
      minify: true,
      sourcemap: false,
      lib: { entry: join(source, 'integrations/mcp-runtime/entry.mjs'), formats: ['es'], fileName: () => 'runtime.mjs' },
      rollupOptions: { external: id => id.startsWith('node:') },
    },
  })
  const runtime = await readFile(join(outDir, 'runtime.mjs'))
  const notices = await thirdPartyNotices(sdkSource, packages)
  const manifest = {
    name: 'forge-shared-mcp-runtime',
    version: '0.1.0',
    private: true,
    type: 'module',
    engines: { node: '>=24' },
    sdk: { name: sdk.name, version: sdk.version, license: sdk.license, lockSha256: digest(lockBytes) },
    entry: 'runtime.mjs',
    dependenciesBundled: packages.map(({ name, version, license }) => ({ name, version, license })),
  }
  await writeFile(join(outDir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await writeFile(join(outDir, 'THIRD_PARTY_NOTICES.md'), notices)
  await writeFile(join(outDir, 'source-package-lock.json'), lockBytes)
  const files = []
  for (const name of await readdir(outDir)) {
    const bytes = await readFile(join(outDir, name))
    files.push({ path: name, bytes: bytes.length, sha256: digest(bytes) })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return {
    sdkVersion: sdk.version,
    sdkLockSha256: digest(lockBytes),
    runtimeSha256: digest(runtime),
    packages: packages.length,
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    files,
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sdkIndex = process.argv.indexOf('--sdk-source')
  if (sdkIndex >= 0 && !process.argv[sdkIndex + 1]) throw new Error('SDK_BUILD_SOURCE_ARGUMENT_REQUIRED')
  const sdkSource = sdkIndex >= 0 ? process.argv[sdkIndex + 1] : undefined
  if (process.argv.includes('--check-only')) {
    const checked = await validateMcpSdkSource(sdkSource)
    console.log(JSON.stringify({ sdkSource: checked.sdkSource, sdkVersion: checked.sdk.version }).replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`))
  } else {
    const outIndex = process.argv.indexOf('--out-dir')
    if (outIndex < 0 || !process.argv[outIndex + 1]) throw new Error('MCP_RUNTIME_OUT_DIR_REQUIRED')
    const outDir = resolve(process.argv[outIndex + 1])
    if (await exists(outDir)) throw new Error('MCP_RUNTIME_OUT_DIR_EXISTS')
    console.log(JSON.stringify(await buildMcpRuntime({ outDir, sdkSource })))
  }
}
