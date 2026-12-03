#requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('ForgeRoot')]
    [string]$BuildRoot = 'D:\DSH-Forge\code\dsh-forge-workbench-build'
)

$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$scripts = Join-Path $project 'scripts'
$workspaceRoot = [IO.Path]::GetFullPath((Join-Path $project '..\..'))
$release = Join-Path $BuildRoot 'release'
$testParent = [IO.Path]::GetFullPath((Join-Path $BuildRoot 'build-cache'))
$testRoot = Join-Path $testParent ('ps-compat-' + [Guid]::NewGuid().ToString('N'))
$destination = Join-Path $testRoot '中文 空格程序'
$archivePath = Join-Path $testRoot '中文 空格发行.zip'
$reportFile = Join-Path $workspaceRoot ('code\dsh-forge-workbench-design\分析\证据\PowerShell兼容回归-' + $PSVersionTable.PSVersion.Major + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
$checks = [Collections.Generic.List[string]]::new()

function Assert-Test([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
    $checks.Add($Message)
}

function Link-FixtureFile([string]$RelativePath) {
    $target = Join-Path $destination $RelativePath
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    New-Item -ItemType HardLink -Path $target -Target (Join-Path $release $RelativePath) | Out-Null
}

try {
    $build = & (Join-Path $scripts 'build-windows.ps1') -BuildRoot $BuildRoot -CheckOnly
    Assert-Test ($build.Status -contains 'Ready') 'build preflight'
    $dev = & (Join-Path $scripts 'dev-windows.ps1') -BuildRoot $BuildRoot -CheckOnly
    Assert-Test ($dev.Status -contains 'Ready') 'development preflight'
    $package = & (Join-Path $scripts 'package-portable.ps1') -BuildRoot $BuildRoot -Executable (Join-Path $release 'DSH-Forge.exe') -CheckOnly
    Assert-Test ($package.Status -eq 'Ready') 'package preflight with existing executable'

    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    foreach ($relative in @(
        'DSH-Forge.exe', 'bundled-runtime\node\node.exe', 'bundled-runtime\node\LICENSE',
        'bundled-runtime\webview2\msedgewebview2.exe', 'bundled-runtime\webview2\runtime-manifest.json',
        'bundled-runtime\vc-runtime\runtime-manifest.json'
    )) { Link-FixtureFile $relative }
    foreach ($file in (Get-ChildItem -LiteralPath (Join-Path $release 'bundled-runtime\vc-runtime') -Filter '*.dll' -File)) {
        Link-FixtureFile ('bundled-runtime\vc-runtime\' + $file.Name)
    }
    $moli = Get-ChildItem -LiteralPath (Join-Path $release 'bundled-runtime\browser\moli') -Filter moli.exe -Recurse -File | Select-Object -First 1
    $moliRelative = $moli.FullName.Substring($release.Length + 1)
    Link-FixtureFile $moliRelative
    $engine = Join-Path $destination 'bundled-runtime\engine'
    $enginePackage = Join-Path $engine 'node_modules\@deepseek-ai\dsh'
    New-Item -ItemType Directory -Force -Path (Join-Path $enginePackage 'lib'), (Join-Path $destination 'data'), (Join-Path $destination '程序工作区') | Out-Null
    Set-Content -LiteralPath (Join-Path $enginePackage 'package.json') -Value '{"name":"@deepseek-ai/dsh","version":"0.2.3-alpha.3"}' -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $engine 'package-lock.json') -Value '{}' -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $enginePackage 'lib\bin.js') -Value '// packaging fixture only' -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $destination 'data\private.txt') -Value 'KEEP_PRIVATE' -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $destination '程序工作区\草稿.md') -Value 'KEEP_DRAFT' -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $destination '使用说明.md') -Value '# 便携打包验证' -Encoding UTF8
    $sourceExe = Join-Path $release 'DSH-Forge.exe'
    $originalHash = (Get-FileHash -LiteralPath $sourceExe).Hash
    & (Join-Path $scripts 'package-portable.ps1') -BuildRoot $BuildRoot -Executable $sourceExe -Destination $destination -ArchivePath $archivePath
    $manifest = Get-Content -LiteralPath (Join-Path $destination 'bundled-runtime\app\release-manifest.json') -Raw | ConvertFrom-Json
    Assert-Test ($manifest.sha256 -eq $originalHash.ToLowerInvariant()) 'executable copied without changes'
    Assert-Test ($manifest.moli.path.StartsWith('bundled-runtime/browser/moli/') -and -not $manifest.moli.path.Contains('\')) 'relative paths use slash separators'
    Assert-Test (-not (Test-Path -LiteralPath (Join-Path $destination 'app'))) 'root application metadata directory not created'
    foreach ($directory in @('Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos')) {
        Assert-Test (Test-Path -LiteralPath (Join-Path $destination ('data\home\' + $directory)) -PathType Container) ("portable home directory prepared: " + $directory)
    }
    Assert-Test ($manifest.defaultWorkspaceDocumentsDirectory -eq '程序工作区') 'default workspace documents directory recorded'
    $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        $names = @($archive.Entries | ForEach-Object FullName)
        Assert-Test ($names -contains 'DSH-Forge/DSH-Forge.exe') 'ZIP creation with Chinese and spaced paths'
        Assert-Test ($names -contains 'DSH-Forge/bundled-runtime/app/release-manifest.json') 'application metadata stored under bundled runtime'
        Assert-Test (@($names | Where-Object { $_ -like 'DSH-Forge/app/*' }).Count -eq 0) 'legacy root application metadata excluded'
        Assert-Test (@($names | Where-Object { $_ -like '*/previous-builds/*' }).Count -eq 0) 'previous executable builds excluded'
        Assert-Test (@($names | Group-Object | Where-Object Count -gt 1).Count -eq 0) 'ZIP contains no duplicate entries'
        Assert-Test (@($names | Where-Object { $_ -like '*/data/*' -or $_ -like '*/程序工作区/*' }).Count -eq 0) 'private state and workspace excluded'
    } finally { $archive.Dispose() }
    Assert-Test ((Get-Content -LiteralPath (Join-Path $destination 'data\private.txt') -Raw).Trim() -eq 'KEEP_PRIVATE') 'existing data preserved'
    $rejected = $false
    try {
        & (Join-Path $scripts 'package-portable.ps1') -BuildRoot $BuildRoot -Executable $sourceExe -Destination $destination -ArchivePath $archivePath
    } catch { $rejected = $_.Exception.Message -like '*压缩包已存在*' }
    Assert-Test $rejected 'existing archive rejected'
    Assert-Test ((Get-FileHash -LiteralPath $sourceExe).Hash -eq $originalHash) 'release executable preserved'
    $result = 'passed'
} catch {
    $result = 'failed'
    $failure = $_.Exception.Message
} finally {
    # Delete only the generated fixture. Hard links are regular directory entries.
    $resolved = [IO.Path]::GetFullPath($testRoot)
    if (-not $resolved.StartsWith($testParent.TrimEnd('\') + '\ps-compat-', [StringComparison]::OrdinalIgnoreCase)) { throw '测试清理目录无效' }
    if (Test-Path -LiteralPath $resolved) { Remove-Item -LiteralPath $resolved -Recurse -Force }
    [ordered]@{ powerShell = $PSVersionTable.PSVersion.ToString(); result = $result; checks = @($checks); error = $failure; compiled = $false; fixtureRemoved = -not (Test-Path -LiteralPath $resolved) } |
        ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $reportFile -Encoding UTF8
}
if ($result -ne 'passed') { throw $failure }
Write-Output "通过 $($checks.Count) 项，证据 $reportFile"
