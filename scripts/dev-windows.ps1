#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')]
    [string]$BuildRoot = 'D:\DSH-Forge\code\dsh-forge-workbench-build',
    [string]$PortableRoot,
    [string]$NodeDirectory,
    [string]$RustDirectory = 'D:\apps\Rust',
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $PortableRoot) { $PortableRoot = Join-Path $BuildRoot 'release' }
if (-not $NodeDirectory) { $NodeDirectory = Join-Path $BuildRoot 'build-tools\node-v24.22.3-win-x64' }
$env:DSH_FORGE_ROOT = [IO.Path]::GetFullPath($PortableRoot)
$env:CARGO_HOME = Join-Path $RustDirectory '.cargo'
$env:RUSTUP_HOME = Join-Path $RustDirectory '.rustup'
$env:CARGO_TARGET_DIR = Join-Path $BuildRoot 'build-cache\cargo-target'
$env:TEMP = Join-Path $BuildRoot 'build-cache\tmp'
$env:TMP = $env:TEMP
$env:npm_config_cache = Join-Path $BuildRoot 'build-cache\npm'
$env:PATH = "$NodeDirectory;$env:CARGO_HOME\bin;$env:PATH"
$nodeExecutable = Join-Path $NodeDirectory 'node.exe'
$npmExecutable = Join-Path $NodeDirectory 'npm.cmd'
$cargoExecutable = Join-Path $RustDirectory '.cargo\bin\cargo.exe'
foreach ($requiredFile in @($nodeExecutable, $npmExecutable, $cargoExecutable)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) { throw "缺少开发工具 $requiredFile" }
}
if ($CheckOnly) {
    & $nodeExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Node 无法运行' }
    & $cargoExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Rust 工具链无法运行' }
    [PSCustomObject]@{ Status = 'Ready'; PowerShell = $PSVersionTable.PSVersion.ToString(); Project = $projectDirectory; PortableRoot = $env:DSH_FORGE_ROOT; Node = $nodeExecutable; Cargo = $cargoExecutable }
    return
}
New-Item -ItemType Directory -Force -Path $env:TEMP, $env:npm_config_cache, $env:CARGO_TARGET_DIR | Out-Null

Push-Location -LiteralPath $projectDirectory
$serverProcess = $null
try {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDirectory 'node_modules\vite\bin\vite.js') -PathType Leaf)) {
        & $npmExecutable ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci 失败，退出码 $LASTEXITCODE" }
    }
    try {
        $existingServer = Invoke-WebRequest -Uri 'http://127.0.0.1:1420' -UseBasicParsing -TimeoutSec 2
        if ($existingServer.Content -notmatch 'DSH Forge') { throw '1420 端口被其他服务占用' }
        Write-Host '复用 1420 端口上的 DSH Forge 前端服务。'
    } catch {
        if ($_.Exception.Message -eq '1420 端口被其他服务占用') { throw }
        $viteScript = Join-Path $projectDirectory 'node_modules\vite\bin\vite.js'
        $viteArguments = @(('"{0}"' -f $viteScript), '--host', '127.0.0.1', '--port', '1420', '--strictPort')
        $serverProcess = Start-Process -FilePath $nodeExecutable -ArgumentList $viteArguments -WorkingDirectory $projectDirectory -WindowStyle Hidden -PassThru
        $serverReady = $false
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            if ($serverProcess.HasExited) { throw 'Vite 服务提前退出，请检查 1420 端口与依赖。' }
            try {
                $response = Invoke-WebRequest -Uri 'http://127.0.0.1:1420' -UseBasicParsing -TimeoutSec 1
                if ($response.Content -match 'DSH Forge') { $serverReady = $true; break }
            } catch { }
            Start-Sleep -Milliseconds 250
        }
        if (-not $serverReady) { throw '前端服务未在规定时间内启动。' }
    }
    & $nodeExecutable (Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\tauri.js') dev
    if ($LASTEXITCODE -ne 0) { throw "Tauri 开发进程退出码 $LASTEXITCODE" }
} finally {
    if ($serverProcess -and -not $serverProcess.HasExited) { Stop-Process -Id $serverProcess.Id -ErrorAction SilentlyContinue }
    Pop-Location
}
