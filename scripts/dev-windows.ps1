#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')]
    [string]$BuildRoot,
    [string]$PortableRoot,
    [string]$NodeDirectory,
    [string]$RustDirectory,
    [string]$PreviewRun,
    [switch]$PrepareRuntime,
    [switch]$BrowserOnly,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $BuildRoot) { $BuildRoot = Join-Path (Split-Path -Parent $projectDirectory) 'dsh-forge-workbench-build' }
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
if ($PreviewRun) {
    if ($PreviewRun -notmatch '^[a-zA-Z0-9_-]{1,80}$') { throw '预览迭代标识无效' }
    $previewDirectory = Join-Path $BuildRoot ('development\live-preview\' + $PreviewRun)
    if (-not (Test-Path -LiteralPath (Join-Path $previewDirectory 'state.json') -PathType Leaf)) { throw '请先在自我研发页面准备实时预览' }
    $projectDirectory = Join-Path $previewDirectory 'source'
    if (-not $PortableRoot) { $PortableRoot = Join-Path $previewDirectory 'runtime' }
}
if (-not $PortableRoot) { $PortableRoot = Join-Path $BuildRoot 'debug' }
if (-not $NodeDirectory) { $NodeDirectory = Join-Path $BuildRoot 'build-tools\node-v24.22.3-win-x64' }
$env:DSH_FORGE_ROOT = [IO.Path]::GetFullPath($PortableRoot)
if ($RustDirectory) {
    $env:CARGO_HOME = Join-Path $RustDirectory '.cargo'
    $env:RUSTUP_HOME = Join-Path $RustDirectory '.rustup'
}
$env:CARGO_TARGET_DIR = Join-Path $BuildRoot 'build-cache\cargo-target'
$env:TEMP = Join-Path $BuildRoot 'build-cache\tmp'
$env:TMP = $env:TEMP
$env:npm_config_cache = Join-Path $BuildRoot 'build-cache\npm'
$env:PATH = "$NodeDirectory;$env:PATH"
$nodeExecutable = Join-Path $NodeDirectory 'node.exe'
$npmExecutable = Join-Path $NodeDirectory 'npm.cmd'
$cargoExecutable = $null
if ($RustDirectory) { $cargoExecutable = Join-Path $RustDirectory '.cargo\bin\cargo.exe'; $env:PATH = "$(Split-Path -Parent $cargoExecutable);$env:PATH" }
elseif (-not $BrowserOnly) { $cargoExecutable = (Get-Command cargo.exe -ErrorAction Stop).Source }
$requiredFiles = @($nodeExecutable, $npmExecutable)
if (-not $BrowserOnly) { $requiredFiles += $cargoExecutable }
foreach ($requiredFile in $requiredFiles) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) { throw "缺少开发工具 $requiredFile" }
}
if ($CheckOnly) {
    & $nodeExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Node 无法运行' }
    if (-not $BrowserOnly) {
        & $cargoExecutable --version
        if ($LASTEXITCODE -ne 0) { throw 'Rust 工具链无法运行' }
    }
    [PSCustomObject]@{ Status = 'Ready'; PowerShell = $PSVersionTable.PSVersion.ToString(); Project = $projectDirectory; PortableRoot = $env:DSH_FORGE_ROOT; Node = $nodeExecutable; Cargo = $cargoExecutable }
    return
}
if ($PreviewRun -and -not $BrowserOnly) {
    $formalRoot = [IO.Path]::GetFullPath((Join-Path $BuildRoot 'release')).TrimEnd('\','/')
    $previewRoot = $env:DSH_FORGE_ROOT.TrimEnd('\','/')
    if ($previewRoot.Equals($formalRoot, [StringComparison]::OrdinalIgnoreCase) -or $previewRoot.StartsWith($formalRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $formalRoot.StartsWith($previewRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '实时预览不能使用或包含正式release运行数据' }
    if ($PrepareRuntime) {
        & $nodeExecutable (Join-Path $PSScriptRoot 'prepare-preview-runtime.mjs') (Join-Path $BuildRoot 'release') $PortableRoot
        if ($LASTEXITCODE -ne 0) { throw '独立开发运行库准备失败，现场保留' }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $PortableRoot 'layout.json') -PathType Leaf)) { throw '独立运行库尚未准备，请首次加 -PrepareRuntime；只看前端可使用 -BrowserOnly' }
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
        $identityCode = "const p=require('node:path'),c=require('node:crypto');console.log(c.createHash('sha256').update(p.resolve(process.argv[1]).replaceAll(String.fromCharCode(92),'/').toLowerCase()).digest('hex'))"
        $expectedIdentity = (& $nodeExecutable -e $identityCode $projectDirectory).Trim()
        $existingServer = Invoke-WebRequest -Uri 'http://127.0.0.1:1420' -UseBasicParsing -TimeoutSec 2
        if ($existingServer.Headers['X-DSH-Forge-Source'] -ne $expectedIdentity) { throw '1420 端口被其他服务或另一预览占用' }
        Write-Host '复用 1420 端口上的 DSH Forge 前端服务。'
    } catch {
        if ($_.Exception.Message -eq '1420 端口被其他服务或另一预览占用') { throw }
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
    if ($BrowserOnly) {
        Write-Host '浏览器预览 http://127.0.0.1:1420，仅前端；桌面工作区与对话能力请使用原生开发窗口。Ctrl+C停止。'
        while (-not $serverProcess -or -not $serverProcess.HasExited) { Start-Sleep -Seconds 1 }
        return
    }
    Write-Host '首次构建开发壳，后续前端由Vite实时更新；Rust改动需重新启动此命令。独立开发资料不会复用正式实例。'
    & $nodeExecutable (Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\tauri.js') dev --release --no-watch
    if ($LASTEXITCODE -ne 0) { throw "Tauri 开发进程退出码 $LASTEXITCODE" }
} finally {
    if ($serverProcess -and -not $serverProcess.HasExited) { Stop-Process -Id $serverProcess.Id -ErrorAction SilentlyContinue }
    Pop-Location
}
