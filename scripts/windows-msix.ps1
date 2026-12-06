param(
    # The folder the NSIS installer put Linger in (`setup.exe /S /D=<folder>`).
    [Parameter(Mandatory=$true)][string]$Installed,
    # The .msix to write.
    [Parameter(Mandatory=$true)][string]$Output,
    # Linger's version, as tauri.conf.json has it; read from there when left out.
    [string]$Version
)
# Packs Linger for the Microsoft Store (#372): the program and files the NSIS
# installer puts on a computer, with the manifest and logos in
# client/src-tauri/windows/msix/. Packing what NSIS installed, rather than a
# list of files of its own, keeps the Store's Linger the same program as the
# download's. The uninstaller stays out: Windows removes a package itself.
#
# The package is unsigned. The Store signs what it accepts; the check that
# installs it (client/scripts/windows-store-check.mjs) signs a copy with a
# throwaway certificate first. Needs the Windows SDK's makeappx and
# makepri, which GitHub's Windows runners have.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$msix = Join-Path $root 'client/src-tauri/windows/msix'

if (!$Version) {
    $Version = (Get-Content (Join-Path $root 'client/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
}
if ($Version -notmatch '^(\d+)\.(\d+)\.(\d+)$') { throw "Not a plain version: $Version" }
# The package's version is Linger's, with the fourth number, which the Store
# keeps for itself, at 0: 1.0.0 goes as 1.0.0.0 (Matt, 2026-12-06, #372).
# The Store refuses a version that starts with 0, so Linger goes there from
# 1.0; Windows itself installs a 0.x package, which the checks use until then.
$packageVersion = '{0}.{1}.{2}.0' -f $Matches[1], $Matches[2], $Matches[3]

function Sdk-Tool([string]$name) {
    $found = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\$name" -ErrorAction SilentlyContinue |
        Sort-Object { [version]($_.Directory.Parent.Name) } -Descending | Select-Object -First 1
    if (!$found) { throw "The Windows SDK's $name is missing" }
    $found.FullName
}
$makeappx = Sdk-Tool 'makeappx.exe'
$makepri = Sdk-Tool 'makepri.exe'

$program = Join-Path $Installed 'linger-client.exe'
if (!(Test-Path $program)) { throw "No linger-client.exe in $Installed" }

$work = Join-Path ([IO.Path]::GetTempPath()) "linger-msix-$PID"
$stage = Join-Path $work 'package'
# $Output as PowerShell reads it, and a name beside it that no *.msix
# matches.
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
$partial = "$target.partial"
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
# The staging copy goes whether packing works or not: it's the whole app.
# The package is packed beside it, copied in next to $Output, and renamed to
# $Output only once whole: the temporary folder can be on another drive,
# where a move is a copy, and a rename on one drive is whole or not at all.
# So a failed packing never leaves a broken package where a release keeps it.
try {
    New-Item -ItemType Directory -Force $stage | Out-Null
    Copy-Item -Recurse (Join-Path $Installed '*') $stage
    Remove-Item -Force (Join-Path $stage 'uninstall.exe') -ErrorAction SilentlyContinue
    Copy-Item -Recurse (Join-Path $msix 'Assets') $stage
    $manifest = (Get-Content (Join-Path $msix 'AppxManifest.xml') -Raw).Replace('{{VERSION}}', $packageVersion)
    [IO.File]::WriteAllText((Join-Path $stage 'AppxManifest.xml'), $manifest, (New-Object Text.UTF8Encoding $false))

    # resources.pri: the index Windows reads the logos through.
    $config = Join-Path $work 'priconfig.xml'
    & $makepri createconfig /cf $config /dq en-US /pv 10.0.0 /o | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "makepri createconfig failed: $LASTEXITCODE" }
    & $makepri new /pr $stage /cf $config /mn (Join-Path $stage 'AppxManifest.xml') /of (Join-Path $stage 'resources.pri') /o | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "makepri new failed: $LASTEXITCODE" }

    $packed = Join-Path $work 'Linger.msix'
    & $makeappx pack /d $stage /p $packed /o
    if ($LASTEXITCODE -ne 0) { throw "makeappx pack failed: $LASTEXITCODE" }
    New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
    Copy-Item $packed $partial
    Move-Item -Force $partial $target
} finally {
    Remove-Item -Force $partial -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
Write-Output "Packed Linger $Version as $packageVersion into $Output"
