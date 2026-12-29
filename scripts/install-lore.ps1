#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# npm may pass a PowerShell 7 module path to Windows PowerShell 5.1.
$env:PSModulePath = Join-Path $PSHOME 'Modules'

$version = '0.16.0'
$archiveName = "lore-v$version-x86_64-pc-windows-msvc.zip"
$url = "https://github.com/EpicGames/lore/releases/download/v$version/$archiveName"
$archiveHash = 'ec89e5a9112924f9c0c0add8b68f7121b6d093e6fbe30d778b8ab145b7664324'
# Verify an existing installation without running an unknown executable.
$files = @{
    'lore.exe' = '983116573670ea5bf42558bcb4acd916f65a2c46cebd4408acf51bc9f74d379c'
    'LICENSE.txt' = '330ebd9c50fa5d2967f4f9acaa82f6226055b0d9c0c90d367db924069f065ef6'
    'THIRD-PARTY-NOTICES.txt' = '30f15ccf35590275240144248793f9c36ea1148eb7e0c76805d5e2d78c555949'
}

function Get-LoreDirectory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Lore 安装目录必须是普通文件夹，已停止安装。$Path"
    }
    return $item.FullName
}

function Assert-LoreInstallation([string]$Path) {
    $directory = Get-LoreDirectory $Path
    foreach ($name in $files.Keys) {
        $file = Join-Path $directory $name
        $item = Get-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
        if (!$item -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $files[$name]) {
            throw "Lore $version 文件缺失或校验失败，未覆盖已有目录。$file"
        }
    }
}

if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or ![Environment]::Is64BitOperatingSystem) {
    throw '此脚本需要 64 位 Windows。'
}
if (!$env:LOCALAPPDATA -or ![IO.Path]::IsPathRooted($env:LOCALAPPDATA)) {
    throw '未找到有效的 LOCALAPPDATA 目录。'
}
$tools = Get-LoreDirectory $env:LOCALAPPDATA
foreach ($name in 'BevyHarness', 'tools') {
    $child = Join-Path $tools $name
    if (!(Test-Path -LiteralPath $child)) {
        [void][IO.Directory]::CreateDirectory($child)
    }
    $tools = Get-LoreDirectory $child
}
$destination = Join-Path $tools "lore-$version"
if (Test-Path -LiteralPath $destination) {
    Assert-LoreInstallation $destination
    Write-Host "已安装 Lore CLI $version，直接复用 $destination\lore.exe"
    return
}

# Stage next to the destination. Directory.Move never replaces an existing directory.
$stage = Join-Path $tools ('.lore-' + [guid]::NewGuid().ToString('N'))
$archive = Join-Path $stage $archiveName
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    Write-Host "正在下载 Lore CLI $version …"
    Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing -TimeoutSec 180
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveHash) {
        throw 'Lore CLI 压缩包 SHA256 校验失败，已停止安装。'
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $stage
    Remove-Item -LiteralPath $archive
    Assert-LoreInstallation $stage
    [IO.Directory]::Move($stage, $destination)
    Write-Host "已安装 Lore CLI $version 到 $destination\lore.exe"
} finally {
    if ((Test-Path -LiteralPath $stage) -and (Get-LoreDirectory $stage) -eq $stage) {
        foreach ($name in @($archiveName) + $files.Keys) {
            [IO.File]::Delete((Join-Path $stage $name))
        }
        [IO.Directory]::Delete($stage)
    }
}
