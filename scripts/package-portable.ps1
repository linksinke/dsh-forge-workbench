#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')][string]$BuildRoot,
    [string]$Executable,
    [string]$Destination,
    [string]$RuntimeSource,
    [string]$SdkSource,
    [string]$PnpmSource,
    [string]$NodeExecutable,
    [string]$ArchivePath,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $BuildRoot) { $BuildRoot = Join-Path (Split-Path -Parent $projectDirectory) 'dsh-forge-workbench-build' }
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
if (-not $Executable) { $Executable = Join-Path $BuildRoot 'build-cache\cargo-target\release\dsh-forge-workbench.exe' }
if (-not $RuntimeSource) { $RuntimeSource = Join-Path $BuildRoot 'release' }
if (-not $Destination) { $Destination = Join-Path $BuildRoot 'release' }
$Executable = [IO.Path]::GetFullPath($Executable)
$Destination = [IO.Path]::GetFullPath($Destination)
$RuntimeSource = [IO.Path]::GetFullPath($RuntimeSource)
if (-not $NodeExecutable) { $NodeExecutable = Join-Path $BuildRoot 'build-tools\node-v24.22.3-win-x64\node.exe' }
if (-not (Test-Path -LiteralPath $NodeExecutable -PathType Leaf)) { throw '请用 -NodeExecutable 指定已安装的打包用 Node。' }
if ($ArchivePath) {
    $ArchivePath = [IO.Path]::GetFullPath($ArchivePath)
    if ([IO.Path]::GetExtension($ArchivePath) -ne '.zip') { throw '压缩包必须使用 .zip 扩展名。' }
    if (Test-Path -LiteralPath $ArchivePath) { throw '压缩包已存在，请使用新文件名。' }
    if (Test-Path -LiteralPath ($ArchivePath + '.manifest.json')) { throw '压缩包清单已存在，请使用新文件名。' }
    $destinationPrefix = $Destination.TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
    if ($ArchivePath.StartsWith($destinationPrefix, [StringComparison]::OrdinalIgnoreCase)) { throw '压缩包必须位于候选目录之外。' }
}
$builder = Join-Path $PSScriptRoot 'package-layout-v2.mjs'
$fixedRelease = [IO.Path]::GetFullPath((Join-Path $BuildRoot 'release'))
$publishingRelease = $Destination.TrimEnd('\','/').Equals($fixedRelease.TrimEnd('\','/'), [StringComparison]::OrdinalIgnoreCase)
if ($publishingRelease) { $builder = Join-Path $PSScriptRoot 'publish-release.mjs' }
$builderArguments = @($builder, '--runtime-source', $RuntimeSource, '--executable', $Executable, '--destination', $Destination, '--tools-root', (Join-Path $BuildRoot 'build-tools'))
if ($SdkSource) { $builderArguments += @('--sdk-source', [IO.Path]::GetFullPath($SdkSource)) }
if ($PnpmSource) { $builderArguments += @('--pnpm-source', [IO.Path]::GetFullPath($PnpmSource)) }
if ($CheckOnly) { $builderArguments += '--check-only' }
$previousConsoleEncoding = [Console]::OutputEncoding
try {
    # Node emits UTF-8 JSON; Windows PowerShell 5.1 otherwise decodes it as OEM.
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $result = & $NodeExecutable @builderArguments
    $builderExitCode = $LASTEXITCODE
} finally {
    [Console]::OutputEncoding = $previousConsoleEncoding
}
if ($builderExitCode -ne 0) { throw '打包或release更新未完成，请查看上方原因及回退记录。' }
$packageResult = $result | ConvertFrom-Json
if ($CheckOnly) { $packageResult; return }
if ($publishingRelease) { Write-Host "Windows程序已更新 $Destination（data和work保留）" }
else { Write-Host "独立候选目录已生成 $Destination" }
if (-not $ArchivePath) { $packageResult; return }
$manifestPath = Join-Path $Destination 'app\meta\release-manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$archiveFiles = @($manifest.files | ForEach-Object { $_.path }) + @('app/meta/release-manifest.json')
$manifestHashes = @{}
foreach ($item in $manifest.files) { $manifestHashes[$item.path] = $item.sha256 }
function Get-PackageSha256([string]$Path) {
    # Keep integrity checks independent of child-session module discovery.
    $stream = [IO.File]::OpenRead($Path)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
        $algorithm.Dispose()
        $stream.Dispose()
    }
}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ArchivePath) | Out-Null
$pendingArchive = $ArchivePath + '.partial-' + [Guid]::NewGuid().ToString('N')
$archive = $null
$zipClock = [Diagnostics.Stopwatch]::StartNew()
$zipLastNotice = 0
$zipCompleted = 0
Write-Host ("[ZIP] 开始归档 {0} 个程序文件，不包含用户数据。" -f $archiveFiles.Count)
try {
    $archive = [IO.Compression.ZipFile]::Open($pendingArchive, [IO.Compression.ZipArchiveMode]::Create)
    foreach ($entry in $archiveFiles) {
        if ($entry -match '(^|/)\.\.(/|$)' -or $entry -notmatch '^(DSH-Forge\.exe|layout\.json|使用说明\.md|app/[^:]+)$') { throw '发行清单包含非法路径。' }
        $file = [IO.Path]::GetFullPath((Join-Path $Destination $entry))
        $prefix = $Destination.TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
        if (-not $file.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw '发行文件越界。' }
        if ($manifestHashes.ContainsKey($entry) -and (Get-PackageSha256 $file) -ne $manifestHashes[$entry]) { throw '发行文件在归档前发生变化。' }
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file, ('DSH-Forge/' + $entry), [IO.Compression.CompressionLevel]::Fastest) | Out-Null
        $zipCompleted++
        if (($zipCompleted % 1000 -eq 0) -or ($zipClock.Elapsed.TotalSeconds - $zipLastNotice -ge 10)) {
            Write-Host ("[ZIP {0:n0}秒] 已归档 {1}/{2} 个文件" -f $zipClock.Elapsed.TotalSeconds, $zipCompleted, $archiveFiles.Count)
            $zipLastNotice = $zipClock.Elapsed.TotalSeconds
        }
    }
    foreach ($directory in @('data/', 'data/extensions/installed/', 'data/extensions/sources/', 'work/default/', 'work/scenes/', 'work/projects/')) { $archive.CreateEntry('DSH-Forge/' + $directory) | Out-Null }
    $archive.Dispose()
    $archive = $null
    Move-Item -LiteralPath $pendingArchive -Destination $ArchivePath
} finally {
    if ($archive) { $archive.Dispose() }
    # Only this invocation's exact partial file may be removed; never delete a runtime tree.
    if (Test-Path -LiteralPath $pendingArchive -PathType Leaf) { Remove-Item -LiteralPath $pendingArchive }
}
[ordered]@{ layoutVersion = 2; archive = [IO.Path]::GetFileName($ArchivePath); sha256 = (Get-PackageSha256 $ArchivePath); files = $archiveFiles.Count; instanceDataIncluded = $false } | ConvertTo-Json | Set-Content -LiteralPath ($ArchivePath + '.manifest.json') -Encoding utf8
Write-Host "ZIP已生成 $ArchivePath"
