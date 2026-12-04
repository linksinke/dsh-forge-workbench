#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')]
    [string]$BuildRoot,
    [string]$NodeDirectory,
    [string]$RustDirectory,
    [string]$RuntimeSource,
    [string]$SdkSource,
    [string]$PnpmSource,
    [string]$PackageDestination,
    [string]$ArchivePath,
    [switch]$SkipTests,
    [switch]$Package,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $BuildRoot) { $BuildRoot = Join-Path (Split-Path -Parent $projectDirectory) 'dsh-forge-workbench-build' }
$cacheDirectory = Join-Path $BuildRoot 'build-cache'
$temporaryDirectory = Join-Path $cacheDirectory 'tmp'
if (-not $NodeDirectory) { $NodeDirectory = Join-Path $BuildRoot 'build-tools\node-v24.22.3-win-x64' }
$nodeExecutable = Join-Path $NodeDirectory 'node.exe'
$npmExecutable = Join-Path $NodeDirectory 'npm.cmd'
$cargoExecutable = $null
if ($RustDirectory) { $cargoExecutable = Join-Path $RustDirectory '.cargo\bin\cargo.exe' }
else {
    $cargoCommand = Get-Command cargo.exe -ErrorAction SilentlyContinue
    if ($cargoCommand) { $cargoExecutable = $cargoCommand.Source }
    else { throw '请用 -RustDirectory 指定已安装Rust，或将cargo.exe加入PATH。' }
}

foreach ($requiredFile in @($nodeExecutable, $npmExecutable, $cargoExecutable)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw "缺少构建工具 $requiredFile，请按分析目录的环境安装记录补齐。"
    }
}

if ($RustDirectory) {
    $env:CARGO_HOME = Join-Path $RustDirectory '.cargo'
    $env:RUSTUP_HOME = Join-Path $RustDirectory '.rustup'
}
$env:CARGO_TARGET_DIR = Join-Path $cacheDirectory 'cargo-target'
$env:TEMP = $temporaryDirectory
$env:TMP = $temporaryDirectory
$env:npm_config_cache = Join-Path $cacheDirectory 'npm'
$env:PATH = "$NodeDirectory;$(Split-Path -Parent $cargoExecutable);$env:PATH"

$testPython = $null
if (-not $SkipTests) {
    $testPython = & $nodeExecutable (Join-Path $PSScriptRoot 'resolve-test-python.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Python测试环境检查失败，请按上方提示准备依赖。' }
    $env:DSH_FORGE_PYTHON = [string]$testPython
    Write-Host "测试Python已验证：$testPython"
}

if ($Package -or $ArchivePath) {
    # Prepare the pinned distribution dependency before the lengthy native build.
    $pnpmArguments = @((Join-Path $PSScriptRoot 'prepare-pnpm.mjs'), '--json', '--tools-root', (Join-Path $BuildRoot 'build-tools'))
    if ($PnpmSource) { $pnpmArguments += @('--source', [IO.Path]::GetFullPath($PnpmSource)) }
    elseif ($RuntimeSource) {
        $pnpmArguments += @('--runtime-source', [IO.Path]::GetFullPath($RuntimeSource))
    } else {
        $pnpmArguments += @('--runtime-source', (Join-Path $BuildRoot 'release'))
    }
    if (-not $CheckOnly) { $pnpmArguments += '--prepare' }
    $pnpmResult = & $nodeExecutable @pnpmArguments
    if ($LASTEXITCODE -ne 0) { throw 'pnpm发行依赖预检失败，尚未开始编译。' }
    $PnpmSource = [string]($pnpmResult | ConvertFrom-Json)
    Write-Host "打包pnpm已验证：$PnpmSource"
}

if ($CheckOnly) {
    & $nodeExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Node 无法运行' }
    & $cargoExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Rust 工具链无法运行' }
    [PSCustomObject]@{ Status = 'Ready'; PowerShell = $PSVersionTable.PSVersion.ToString(); Project = $projectDirectory; Node = $nodeExecutable; Cargo = $cargoExecutable; Python = $testPython; Cache = $cacheDirectory }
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
    # A successful source build records the layout-aware executable fingerprint.
    $receiptPath = $application + '.layout.json'
    if (Test-Path -LiteralPath $receiptPath) { Remove-Item -LiteralPath $receiptPath }
    & $nodeExecutable (Join-Path $PSScriptRoot 'package-layout-v2.mjs') --write-executable-receipt --executable $application
    if ($LASTEXITCODE -ne 0) { throw '目录版本构建回执写入失败' }

    if ($Package -or $ArchivePath) {
        & (Join-Path $PSScriptRoot 'package-portable.ps1') -BuildRoot $BuildRoot -Executable $application -ArchivePath $ArchivePath -RuntimeSource $RuntimeSource -SdkSource $SdkSource -PnpmSource $PnpmSource -Destination $PackageDestination -NodeExecutable $nodeExecutable
        if (-not $?) { throw '便携发行准备失败' }
    }
} finally {
    Pop-Location
}
