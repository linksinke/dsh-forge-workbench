import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const probe = 'import json,sys,yaml; print(json.dumps({"executable":sys.executable,"version":yaml.__version__}))'

// Resolve shims in PowerShell, then pass the real executable to Node. Node's
// direct executable search does not follow Windows .bat shims like a shell does.
const windowsDiscovery = String.raw`
$ErrorActionPreference = 'Stop'
$paths = @()
$commands = if ($env:DSH_FORGE_PYTHON_CANDIDATE) {
    @(Get-Command $env:DSH_FORGE_PYTHON_CANDIDATE -ErrorAction SilentlyContinue)
} else {
    @(Get-Command python,python3 -All -ErrorAction SilentlyContinue)
}
foreach ($command in $commands) {
    if ($command.CommandType -notin @('Application', 'ExternalScript')) { continue }
    try {
        $output = & $command.Source -B -c 'import sys; print(sys.executable)' 2>$null
        if ($LASTEXITCODE -eq 0 -and $output) { $paths += [string]($output | Select-Object -Last 1) }
    } catch { }
}
ConvertTo-Json -InputObject @($paths) -Compress
`

export function resolveTestPython({ env = process.env, root = projectRoot, platform = process.platform, run = spawnSync, exists = existsSync } = {}) {
  const options = { encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...env, PYTHONUTF8: '1' } }
  const candidates = []
  const explicit = env.DSH_FORGE_PYTHON?.trim()
  if (explicit) candidates.push([explicit, []])
  else {
    for (const folder of ['.venv', 'venv']) {
      const path = resolve(root, folder, platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      if (exists(path)) candidates.push([path, []])
    }
  }
  if (platform === 'win32' && (!explicit || !explicit.toLowerCase().endsWith('.exe'))) {
    const discovered = run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsDiscovery], {
      ...options, env: { ...options.env, DSH_FORGE_PYTHON_CANDIDATE: explicit || '' },
    })
    if (discovered.status === 0) {
      try {
        const paths = JSON.parse(discovered.stdout.trim())
        if (Array.isArray(paths)) for (const path of paths) if (typeof path === 'string' && path.trim()) candidates.push([path.trim(), []])
      } catch { /* Continue with direct executable discovery. */ }
    }
  }
  if (!explicit) {
    for (const directory of (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean)) {
      for (const name of platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python']) {
        const path = resolve(directory.replace(/^"|"$/g, ''), name)
        if (exists(path)) candidates.push([path, []])
      }
    }
    if (platform === 'win32') candidates.push(['py', ['-3']])
    candidates.push(['python3', []], ['python', []])
  }
  const seen = new Set()
  for (const [command, prefix] of candidates) {
    const key = JSON.stringify([platform === 'win32' ? command.toLowerCase() : command, prefix])
    if (seen.has(key)) continue
    seen.add(key)
    const result = run(command, [...prefix, '-B', '-c', probe], options)
    if (result.status !== 0 || result.error) continue
    try {
      const data = JSON.parse(result.stdout.trim())
      if (typeof data.executable === 'string' && data.executable && typeof data.version === 'string') return data
    } catch { /* A shim may print a banner; it is not a validated interpreter. */ }
  }
  throw new Error(explicit
    ? 'DSH_FORGE_PYTHON 指定的 Python 无法运行或缺少 PyYAML。请检查该环境，或移除此覆盖以自动查找。'
    : '未找到能导入 PyYAML 的 Python。请准备项目 .venv 并安装 PyYAML（python -m pip install PyYAML），或提供已安装依赖的 Python；不会自动安装或跳过测试。')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(resolveTestPython().executable) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
