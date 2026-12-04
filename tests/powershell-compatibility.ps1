#requires -Version 5.1
[CmdletBinding()]
param([Alias('ForgeRoot')][string]$BuildRoot, [string]$NodeExecutable)
$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $BuildRoot) { $BuildRoot = Join-Path (Split-Path -Parent $project) 'dsh-forge-workbench-build' }
if (-not $NodeExecutable) { $NodeExecutable = Join-Path $BuildRoot 'build-tools\node-v24.22.3-win-x64\node.exe' }
if (-not (Test-Path -LiteralPath $NodeExecutable -PathType Leaf)) { throw '请指定已有Node路径。' }
# The shared behavioral case creates only synthetic runtime/executable inputs and a fresh temp output.
$previousPackagePowerShell = $env:FORGE_PACKAGE_POWERSHELL
$env:FORGE_PACKAGE_POWERSHELL = (Get-Process -Id $PID).Path
Push-Location -LiteralPath $project
try {
    & $NodeExecutable --experimental-strip-types --test '--test-name-pattern=真实打包器' tests/portable-layout.test.ts
    if ($LASTEXITCODE -ne 0) { throw '目录与ZIP隔离回归失败。' }
} finally {
    $env:FORGE_PACKAGE_POWERSHELL = $previousPackagePowerShell
    Pop-Location
}
