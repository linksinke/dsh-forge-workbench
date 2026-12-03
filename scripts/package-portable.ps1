#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')]
    [string]$BuildRoot = 'D:\DSH-Forge\code\dsh-forge-workbench-build',
    [string]$Executable,
    [string]$Destination,
    [string]$ArchivePath,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

function Get-PackageRelativePath([string]$Root, [string]$File) {
    $rootPrefix = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $absoluteFile = [IO.Path]::GetFullPath($File)
    if (-not $absoluteFile.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "发行文件超出程序目录 $absoluteFile"
    }
    return $absoluteFile.Substring($rootPrefix.Length).Replace('\', '/')
}
$projectDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $Executable) { $Executable = Join-Path $BuildRoot 'build-cache\cargo-target\release\dsh-forge-workbench.exe' }
if (-not $Destination) { $Destination = Join-Path $BuildRoot 'release' }
$Executable = [IO.Path]::GetFullPath($Executable)
$Destination = [IO.Path]::GetFullPath($Destination)
if ($ArchivePath) {
    $ArchivePath = [IO.Path]::GetFullPath($ArchivePath)
    if ([IO.Path]::GetExtension($ArchivePath) -ne '.zip') { throw '便携压缩包必须使用 .zip 扩展名。' }
    if (Test-Path -LiteralPath $ArchivePath) { throw "压缩包已存在，请指定新文件名 $ArchivePath" }
}
$targetExecutable = Join-Path $Destination 'DSH-Forge.exe'
$applicationDirectory = Join-Path $Destination 'bundled-runtime\app'
$engineDirectory = Join-Path $Destination 'bundled-runtime\engine'
$enginePackageFile = Join-Path $engineDirectory 'node_modules\@deepseek-ai\dsh\package.json'
$moliDirectory = Join-Path $Destination 'bundled-runtime\browser\moli'
$crtDirectory = Join-Path $Destination 'bundled-runtime\vc-runtime'
$webviewDirectory = Join-Path $Destination 'bundled-runtime\webview2'
$portableDirectories = @(
    'data\app', 'data\engine', 'data\webview', 'data\browser\profiles',
    'data\browser\downloads', 'data\browser\traces', 'data\logs', 'data\backups',
    'data\tmp', 'data\home\AppData\Local', 'data\home\AppData\Roaming',
    'data\home\.cache', 'data\home\.config', 'data\home\.local\share',
    'data\home\Desktop', 'data\home\Documents', 'data\home\Downloads',
    'data\home\Pictures', 'data\home\Music', 'data\home\Videos',
    '程序工作区', '场景工作区'
)
$requiredFiles = @(
    $Executable,
    (Join-Path $Destination 'bundled-runtime\node\node.exe'),
    (Join-Path $Destination 'bundled-runtime\node\LICENSE'),
    (Join-Path $engineDirectory 'package-lock.json'),
    (Join-Path $engineDirectory 'node_modules\@deepseek-ai\dsh\lib\bin.js'),
    $enginePackageFile
)
$requiredCrtNames = @('msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')
$requiredFiles += $requiredCrtNames | ForEach-Object { Join-Path $crtDirectory $_ }
$requiredFiles += Join-Path $crtDirectory 'runtime-manifest.json'
$requiredFiles += Join-Path $webviewDirectory 'msedgewebview2.exe'
$requiredFiles += Join-Path $webviewDirectory 'runtime-manifest.json'
foreach ($requiredFile in $requiredFiles) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        if ($requiredFile -eq $Executable) { throw "未找到构建产物 $Executable，请先运行 .\build-windows.ps1，或用 -Executable 指定已有 EXE。" }
        throw "便携发行缺少文件 $requiredFile"
    }
}
$moli = Get-ChildItem -LiteralPath $moliDirectory -Filter 'moli.exe' -File -Recurse | Select-Object -First 1
if (-not $moli) { throw "便携发行缺少 Moli，检查 $moliDirectory" }
$enginePackage = Get-Content -LiteralPath $enginePackageFile -Raw | ConvertFrom-Json
if ($enginePackage.version -ne '0.2.3-alpha.3') { throw "引擎版本不匹配，实际为 $($enginePackage.version)" }
$nodeExecutable = Join-Path $Destination 'bundled-runtime\node\node.exe'
$nodeVersionOutput = & $nodeExecutable --version
if ($LASTEXITCODE -ne 0 -or $nodeVersionOutput -notmatch '^v\d+\.\d+\.\d+$') { throw '便携 Node 版本检查失败' }
$nodeVersion = $nodeVersionOutput.TrimStart('v')
$moliVersionOutput = & $moli.FullName --version
if ($LASTEXITCODE -ne 0 -or $moliVersionOutput -notmatch '^moli (\d+\.\d+\.\d+)') { throw 'Moli 版本检查失败' }
$moliVersion = $Matches[1]
$crtManifest = Get-Content -LiteralPath (Join-Path $crtDirectory 'runtime-manifest.json') -Raw | ConvertFrom-Json
$crtFiles = @(Get-ChildItem -LiteralPath $crtDirectory -Filter '*.dll' -File | ForEach-Object {
    @{ file = $_.Name; version = $_.VersionInfo.FileVersion; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
})
$package = Get-Content -LiteralPath (Join-Path $projectDirectory 'package.json') -Raw | ConvertFrom-Json
if ($CheckOnly) {
    [PSCustomObject]@{ Status = 'Ready'; Application = $Executable; Destination = $Destination; Archive = $ArchivePath; Engine = $enginePackage.version; Node = $nodeVersion; Moli = $moliVersion; CrtFiles = $crtFiles.Count }
    return
}

foreach ($runningProcess in (Get-Process -Name 'DSH-Forge' -ErrorAction SilentlyContinue)) {
    if ($runningProcess.Path -and [IO.Path]::GetFullPath($runningProcess.Path) -eq $targetExecutable) {
        throw '请先关闭发行目录中的 DSH Forge，再更新程序文件。'
    }
}
foreach ($relativeDirectory in $portableDirectories) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Destination $relativeDirectory) | Out-Null
}
New-Item -ItemType Directory -Force -Path $applicationDirectory, (Join-Path $applicationDirectory 'licenses') | Out-Null
if (Test-Path -LiteralPath $targetExecutable -PathType Leaf) {
    $backupDirectory = Join-Path $applicationDirectory 'previous-builds'
    New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
    $previousHash = (Get-FileHash -LiteralPath $targetExecutable -Algorithm SHA256).Hash.ToLowerInvariant()
    $backupFile = Join-Path $backupDirectory ("DSH-Forge-$($previousHash.Substring(0, 12)).exe")
    if (-not (Test-Path -LiteralPath $backupFile)) { Copy-Item -LiteralPath $targetExecutable -Destination $backupFile }
}
$stagedExecutable = Join-Path $applicationDirectory ('DSH-Forge-' + [Guid]::NewGuid().ToString('N') + '.exe')
Copy-Item -LiteralPath $Executable -Destination $stagedExecutable
Move-Item -LiteralPath $stagedExecutable -Destination $targetExecutable -Force

$licenseFiles = @(
    @{ Source = Join-Path $Destination 'bundled-runtime\node\LICENSE'; Name = 'Node-LICENSE.txt' },
    @{ Source = Join-Path $engineDirectory 'node_modules\@deepseek-ai\dsh\LICENSE'; Name = 'DeepSeek-Harness-LICENSE.txt' },
    @{ Source = Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\LICENSE-MIT'; Name = 'Tauri-LICENSE-MIT.txt' },
    @{ Source = Join-Path $projectDirectory 'node_modules\@tauri-apps\cli\LICENSE-APACHE-2.0'; Name = 'Tauri-LICENSE-APACHE.txt' },
    @{ Source = Join-Path $projectDirectory 'public\fonts\OFL.txt'; Name = 'InstrumentSans-OFL.txt' }
)
foreach ($license in $licenseFiles) {
    if (Test-Path -LiteralPath $license.Source -PathType Leaf) { Copy-Item -LiteralPath $license.Source -Destination (Join-Path $applicationDirectory ('licenses\' + $license.Name)) -Force }
}
$manifest = [ordered]@{
    product = 'DSH Forge'
    version = $package.version
    platform = 'windows-x64'
    builtAt = [DateTimeOffset]::Now.ToString('o')
    executable = 'DSH-Forge.exe'
    sha256 = (Get-FileHash -LiteralPath $targetExecutable -Algorithm SHA256).Hash.ToLowerInvariant()
    engine = @{ name = $enginePackage.name; version = $enginePackage.version; lockSha256 = (Get-FileHash -LiteralPath (Join-Path $engineDirectory 'package-lock.json') -Algorithm SHA256).Hash.ToLowerInvariant() }
    node = @{ version = $nodeVersion; path = 'bundled-runtime/node/node.exe'; sha256 = (Get-FileHash -LiteralPath $nodeExecutable -Algorithm SHA256).Hash.ToLowerInvariant() }
    moli = @{ version = $moliVersion; path = Get-PackageRelativePath $Destination $moli.FullName; sha256 = (Get-FileHash -LiteralPath $moli.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
    visualCppRuntime = @{ path = 'bundled-runtime/vc-runtime'; deployment = $crtManifest.Deployment; files = $crtFiles }
    data = 'data'
    workspace = '程序工作区'
    sceneWorkspaces = '场景工作区'
    portableHome = 'data/home'
    portableHomeDirectories = @('Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos')
    workspaceRegistration = 'official workspace/create per saved scene directory'
    enginePatchOnStartup = $false
    webview2 = @{ path = 'bundled-runtime/webview2'; version = (Get-Item -LiteralPath (Join-Path $webviewDirectory 'msedgewebview2.exe')).VersionInfo.FileVersion; deployment = 'Fixed Version Runtime'; sha256 = (Get-FileHash -LiteralPath (Join-Path $webviewDirectory 'msedgewebview2.exe') -Algorithm SHA256).Hash.ToLowerInvariant() }
    requires = @('Windows x64')
}
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $applicationDirectory 'release-manifest.json') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $projectDirectory 'package-lock.json') -Destination (Join-Path $applicationDirectory 'frontend-package-lock.json') -Force
Write-Host "便携程序已准备 $targetExecutable"
Write-Host "发行清单已写入 $(Join-Path $applicationDirectory 'release-manifest.json')"

if ($ArchivePath) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    # Application metadata is allowlisted below so previous builds never enter a fresh distribution.
    $applicationPrefix = [IO.Path]::GetFullPath($applicationDirectory).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $archiveFiles = @(
        Get-Item -LiteralPath $targetExecutable
        Get-Item -LiteralPath (Join-Path $applicationDirectory 'release-manifest.json')
        Get-Item -LiteralPath (Join-Path $applicationDirectory 'frontend-package-lock.json')
        Get-ChildItem -LiteralPath (Join-Path $applicationDirectory 'licenses') -File
        foreach ($directory in @('bundled-runtime', 'bundled-plugins', 'bundled-skills')) {
            $path = Join-Path $Destination $directory
            if (Test-Path -LiteralPath $path -PathType Container) {
                Get-ChildItem -LiteralPath $path -Recurse -File -Force |
                    Where-Object { -not $_.FullName.StartsWith($applicationPrefix, [StringComparison]::OrdinalIgnoreCase) }
            }
        }
        $instructions = Join-Path $Destination '使用说明.md'
        if (Test-Path -LiteralPath $instructions -PathType Leaf) { Get-Item -LiteralPath $instructions }
    )
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ArchivePath) | Out-Null
    $pendingArchive = $ArchivePath + '.partial-' + [Guid]::NewGuid().ToString('N')
    $archive = $null
    try {
        $archive = [IO.Compression.ZipFile]::Open($pendingArchive, [IO.Compression.ZipArchiveMode]::Create)
        foreach ($file in $archiveFiles) {
            $relative = Get-PackageRelativePath $Destination $file.FullName
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, ('DSH-Forge/' + $relative), [IO.Compression.CompressionLevel]::Fastest) | Out-Null
        }
        $archive.Dispose()
        $archive = $null
        Move-Item -LiteralPath $pendingArchive -Destination $ArchivePath
    } finally {
        if ($archive) { $archive.Dispose() }
        if (Test-Path -LiteralPath $pendingArchive) { Remove-Item -LiteralPath $pendingArchive }
    }
    [ordered]@{
        product = 'DSH Forge'
        version = $package.version
        createdAt = [DateTimeOffset]::Now.ToString('o')
        archive = [IO.Path]::GetFileName($ArchivePath)
        sha256 = (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        files = $archiveFiles.Count
        dataIncluded = $false
        requires = $manifest.requires
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath ($ArchivePath + '.manifest.json') -Encoding utf8
    Write-Host "便携压缩包已生成 $ArchivePath"
}
