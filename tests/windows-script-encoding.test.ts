import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

test('Windows构建脚本保留UTF8标记并通过PowerShell5解析，中文不破坏语法', { skip: process.platform !== 'win32' }, () => {
  const paths = ['../scripts/build-windows.ps1', '../scripts/package-portable.ps1', '../scripts/dev-windows.ps1', './powershell-compatibility.ps1']
    .map(path => fileURLToPath(new URL(path, import.meta.url)))
  for (const path of paths) {
    const bytes = readFileSync(path)
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf', `${path}: 中文PowerShell5脚本需要UTF8 BOM`)
  }
  const powershell = join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = '$paths = $env:FORGE_PS_PARSE_PATHS | ConvertFrom-Json; foreach ($path in $paths) { $tokens=$null; $errors=$null; [System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors) | Out-Null; if ($errors.Count) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 } }; Write-Output "parse_ok"'
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, FORGE_PS_PARSE_PATHS: JSON.stringify(paths) },
  })
  assert.equal(result.status, 0, `${result.error?.message || ''}\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /parse_ok/)
})
