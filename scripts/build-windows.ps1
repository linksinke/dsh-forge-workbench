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
    [switch]$BuildOnly,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $BuildRoot) { $BuildRoot = Join-Path (Split-Path -Parent $projectDirectory) 'dsh-forge-workbench-build' }
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
if ($BuildOnly -and ($Package -or $ArchivePath -or $PackageDestination)) { throw '-BuildOnly 不能与发行参数同时使用。' }
$assembleRelease = -not $BuildOnly
if (-not $PackageDestination) { $PackageDestination = Join-Path $BuildRoot 'release' }
if ($Package -and -not $ArchivePath) { $ArchivePath = Join-Path $BuildRoot ('DSH-Forge-portable-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.zip') }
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
$env:npm_config_cache = Join-Path $cacheDirectory 'npm'
$env:PATH = "$NodeDirectory;$(Split-Path -Parent $cargoExecutable);$env:PATH"

if ($assembleRelease) {
    Write-Host '[预检] 检查MCP SDK构建源码与锁定依赖（不读取发行目录中的SDK源码）'
    $sdkArguments = @((Join-Path $PSScriptRoot 'build-mcp-runtime.mjs'), '--check-only')
    if ($SdkSource) { $sdkArguments += @('--sdk-source', [IO.Path]::GetFullPath($SdkSource)) }
    $sdkChecked = & $nodeExecutable @sdkArguments
    if ($LASTEXITCODE -ne 0) { throw 'SDK构建依赖预检失败，尚未开始编译；请按上方提示准备依赖。' }
    $SdkSource = [string](($sdkChecked | ConvertFrom-Json).sdkSource)
}
if ($assembleRelease -and [IO.Path]::GetFullPath($PackageDestination).TrimEnd('\','/').Equals((Join-Path $BuildRoot 'release').TrimEnd('\','/'), [StringComparison]::OrdinalIgnoreCase)) {
    Write-Host '[预检] 检查release占用及上次更新状态（尚未开始编译）'
    & $nodeExecutable (Join-Path $PSScriptRoot 'publish-release.mjs') --destination $PackageDestination --preflight-only
    if ($LASTEXITCODE -ne 0) { throw '发行预检未通过，未开始测试或编译。请先处理上方占用/未完成更新，不必重复编译。' }
}
if ($ArchivePath) {
    $ArchivePath = [IO.Path]::GetFullPath($ArchivePath)
    if ([IO.Path]::GetExtension($ArchivePath) -ne '.zip') { throw '压缩包必须使用 .zip 扩展名。' }
    if ((Test-Path -LiteralPath $ArchivePath) -or (Test-Path -LiteralPath ($ArchivePath + '.manifest.json'))) { throw '压缩包或清单已存在，请指定新的 -ArchivePath。' }
    if ($ArchivePath.StartsWith(([IO.Path]::GetFullPath($PackageDestination).TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw '压缩包必须放在release/候选目录之外。' }
    Write-Host "ZIP输出：$ArchivePath"
}
$buildClock = [Diagnostics.Stopwatch]::StartNew()
$testPython = $null
if (-not $SkipTests) {
    $testPython = & $nodeExecutable (Join-Path $PSScriptRoot 'resolve-test-python.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Python测试环境检查失败，请按上方提示准备依赖。' }
    $env:DSH_FORGE_PYTHON = [string]$testPython
    Write-Host "测试Python已验证：$testPython"
}

if ($assembleRelease) {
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
    [PSCustomObject]@{ Status = 'Ready'; PowerShell = $PSVersionTable.PSVersion.ToString(); Project = $projectDirectory; Node = $nodeExecutable; Cargo = $cargoExecutable; Python = $testPython; Cache = $cacheDirectory; RustTestProfile = 'release'; AssembleRelease = $assembleRelease; Destination = $PackageDestination; ArchivePath = $ArchivePath }
    return
}

$env:TEMP = $temporaryDirectory
$env:TMP = $temporaryDirectory
New-Item -ItemType Directory -Force -Path $temporaryDirectory, (Join-Path $cacheDirectory 'npm'), (Join-Path $cacheDirectory 'cargo-target') | Out-Null

Push-Location -LiteralPath $projectDirectory
try {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\tauri.js') -PathType Leaf)) {
        & $npmExecutable ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci 失败，退出码 $LASTEXITCODE" }
    }

    if (-not $SkipTests) {
        Write-Host '[1/5] 前端回归测试'
        & $npmExecutable test
        if ($LASTEXITCODE -ne 0) { throw "前端回归测试失败，退出码 $LASTEXITCODE" }
        Write-Host '[2/5] Rust release测试（首次编译依赖较慢，复用release缓存，不生成debug测试缓存）'
        & $cargoExecutable test --release --manifest-path (Join-Path $projectDirectory 'src-tauri\Cargo.toml') --lib
        if ($LASTEXITCODE -ne 0) { throw "Rust 测试失败，退出码 $LASTEXITCODE" }
    }

    Write-Host '[3/5] TypeScript检查与前端构建'
    & $npmExecutable run build
    if ($LASTEXITCODE -ne 0) { throw "React 构建失败，退出码 $LASTEXITCODE" }
    Write-Host '[4/5] 编译Windows release程序'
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

    if ($assembleRelease) {
        Write-Host '[5/5] 组装校验并更新release；数万个运行库文件需要时间，请查看定期状态提示'
        & (Join-Path $PSScriptRoot 'package-portable.ps1') -BuildRoot $BuildRoot -Executable $application -ArchivePath $ArchivePath -RuntimeSource $RuntimeSource -SdkSource $SdkSource -PnpmSource $PnpmSource -Destination $PackageDestination -NodeExecutable $nodeExecutable
        if (-not $?) { throw '便携发行准备失败' }
    }
    Write-Host ("全部完成，耗时 {0:n1} 分钟。" -f $buildClock.Elapsed.TotalMinutes)
} finally {
    Pop-Location
}
