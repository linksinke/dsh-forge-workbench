#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')]
    [string]$BuildRoot = 'D:\DSH-Forge\code\dsh-forge-workbench-build',
    [string]$NodeDirectory,
    [string]$RustDirectory = 'D:\apps\Rust',
    [string]$ArchivePath,
    [switch]$SkipTests,
    [switch]$Package,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$cacheDirectory = Join-Path $BuildRoot 'build-cache'
$temporaryDirectory = Join-Path $cacheDirectory 'tmp'
if (-not $NodeDirectory) { $NodeDirectory = Join-Path $BuildRoot 'build-tools\node-v24.22.3-win-x64' }
$nodeExecutable = Join-Path $NodeDirectory 'node.exe'
$npmExecutable = Join-Path $NodeDirectory 'npm.cmd'
$cargoExecutable = Join-Path $RustDirectory '.cargo\bin\cargo.exe'

foreach ($requiredFile in @($nodeExecutable, $npmExecutable, $cargoExecutable)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw "缺少构建工具 $requiredFile，请按分析目录的环境安装记录补齐。"
    }
}

$env:CARGO_HOME = Join-Path $RustDirectory '.cargo'
$env:RUSTUP_HOME = Join-Path $RustDirectory '.rustup'
$env:CARGO_TARGET_DIR = Join-Path $cacheDirectory 'cargo-target'
$env:TEMP = $temporaryDirectory
$env:TMP = $temporaryDirectory
$env:npm_config_cache = Join-Path $cacheDirectory 'npm'
$env:PATH = "$NodeDirectory;$env:CARGO_HOME\bin;$env:PATH"

if ($CheckOnly) {
    & $nodeExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Node 无法运行' }
    & $cargoExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Rust 工具链无法运行' }
    [PSCustomObject]@{ Status = 'Ready'; PowerShell = $PSVersionTable.PSVersion.ToString(); Project = $projectDirectory; Node = $nodeExecutable; Cargo = $cargoExecutable; Cache = $cacheDirectory }
    return
}

New-Item -ItemType Directory -Force -Path $temporaryDirectory, (Join-Path $cacheDirectory 'npm'), (Join-Path $cacheDirectory 'cargo-target') | Out-Null

Push-Location -LiteralPath $projectDirectory
try {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\tauri.js') -PathType Leaf)) {
        & $npmExecutable ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci 失败，退出码 $LASTEXITCODE" }
    }

    if (-not $SkipTests) {
        & $npmExecutable test
        if ($LASTEXITCODE -ne 0) { throw "前端回归测试失败，退出码 $LASTEXITCODE" }
        & $cargoExecutable test --manifest-path (Join-Path $projectDirectory 'src-tauri\Cargo.toml') --lib
        if ($LASTEXITCODE -ne 0) { throw "Rust 测试失败，退出码 $LASTEXITCODE" }
    }

    & $npmExecutable run build
    if ($LASTEXITCODE -ne 0) { throw "React 构建失败，退出码 $LASTEXITCODE" }
    & $nodeExecutable (Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\tauri.js') build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw "Tauri 构建失败，退出码 $LASTEXITCODE" }

    $application = Join-Path $env:CARGO_TARGET_DIR 'release\dsh-forge-workbench.exe'
    if (-not (Test-Path -LiteralPath $application -PathType Leaf)) { throw "未找到构建产物 $application" }
    Write-Host "Windows 程序已构建 $application"

    if ($Package -or $ArchivePath) {
        & (Join-Path $PSScriptRoot 'package-portable.ps1') -BuildRoot $BuildRoot -Executable $application -ArchivePath $ArchivePath
        if (-not $?) { throw '便携发行准备失败' }
    }
} finally {
    Pop-Location
}
