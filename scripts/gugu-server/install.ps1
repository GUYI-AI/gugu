#Requires -Version 5.1
# Local Windows x64 installation. Run under the Windows user who will own this device.
[CmdletBinding()]
param(
    [ValidateSet('stable','beta')][string]$Channel = 'stable',
    [string]$Version,
    [string]$Package,
    [string]$Sha256,
    [switch]$NoLogin,
    [switch]$NoService
)
$ErrorActionPreference = 'Stop'
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -or $env:PROCESSOR_ARCHITEW6432) { throw 'Use native Windows x64 PowerShell.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (!$NoService -and !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Startup before sign-in requires an elevated PowerShell for this user. Use -NoService -NoLogin for a manual installation.'
}
if ($NoService -and !$NoLogin) { throw 'Use -NoService with -NoLogin. Start manually with run, then login in a second shell.' }
if ($Version -and $Version -notmatch '^[0-9][0-9a-zA-Z.-]{0,63}$') { throw 'Invalid package version' }
if ($Package -and (!$Version -or !$Sha256)) { throw 'Local installation requires -Package, -Version and -Sha256' }
$base = 'https://download.gugu.nextmind.space/releases/server'
if ($env:GUGU_SERVER_DOWNLOAD_BASE) { $base = $env:GUGU_SERVER_DOWNLOAD_BASE.TrimEnd('/') }
if ($base -notmatch '^https://[^/]+(/|$)' -and $base -notmatch '^http://(localhost|127\.0\.0\.1)(:\d+)?(/|$)') { throw 'Invalid download origin' }
$command = if ($Channel -eq 'stable') { 'gugu-server' } else { "gugu-server-$Channel" }
$root = Join-Path $env:USERPROFILE ".$command"
if ($env:GUGU_SERVER_HOME) { $root = [IO.Path]::GetFullPath($env:GUGU_SERVER_HOME) }
$env:GUGU_SERVER_HOME = $root
$bin = Join-Path $root 'bin'
$versions = Join-Path $root 'versions'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (!(Test-Path -LiteralPath $tar)) { throw 'Windows tar.exe is required.' }
if (Test-Path -LiteralPath $root) {
    if ((Get-Item -Force -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Server home cannot be a link' }
    $identityFile = Join-Path $root 'installation.json'
    if (!(Test-Path -LiteralPath $identityFile) -and (Get-ChildItem -LiteralPath $root -Force | Select-Object -First 1)) {
        throw 'Refusing to install over an unrecognized directory'
    }
    if ((Test-Path -LiteralPath $identityFile) -and (Get-Content -LiteralPath $identityFile -Raw | ConvertFrom-Json).channel -ne $Channel) {
        throw 'Installation channel does not match this package'
    }
}
[IO.Directory]::CreateDirectory($root) | Out-Null
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity.User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
}
Set-Acl -LiteralPath $root -AclObject $acl
$stage = Join-Path $root ('.install-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null
function Invoke-Server([string]$File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Server $($Arguments[0]) failed ($LASTEXITCODE)" }
}
try {
    if (!$Package) {
        $feed = if ($Version) { $Version } else { $Channel }
        $line = (Invoke-WebRequest -UseBasicParsing -Uri "$base/$feed/windows-x64.txt").Content.Trim()
        if ($line -cnotmatch '^([0-9][0-9A-Za-z.-]{0,63}) ([0-9a-f]{64}) (\S+)$') { throw 'Invalid Windows manifest' }
        $release, $digest, $url = $Matches[1], $Matches[2], $Matches[3]
        if (($Version -and $Version -cne $release) -or ($Sha256 -and $Sha256 -ne $digest)) { throw 'Pinned package mismatch' }
        if ($url -cne "$base/$release/gugu-server-$release-windows-x64.tar.gz") { throw 'Unexpected package URL' }
        $Version = $release
        $Sha256 = $digest
        $Package = Join-Path $stage 'package.tar.gz'
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $Package
    }
    if ($Sha256 -notmatch '^[0-9a-f]{64}$' -or (Get-FileHash -LiteralPath $Package -Algorithm SHA256).Hash -ne $Sha256) {
        throw 'Server package SHA-256 mismatch'
    }
    $target = Join-Path $versions $Version
    $candidate = Join-Path $stage "gugu-server-$Version-windows-x64"
    & $tar -xzf $Package -C $stage
    if ($LASTEXITCODE -ne 0) { throw 'Server extraction failed' }
    $launcher = Join-Path $candidate 'bin\gugu-server.cmd'
    if ((Get-Content -LiteralPath (Join-Path $candidate 'version') -Raw).Trim() -cne $Version) { throw 'Package version mismatch' }
    Invoke-Server $launcher @('protocol')
    Invoke-Server $launcher @('selftest')
    [IO.Directory]::CreateDirectory($versions) | Out-Null
    [IO.Directory]::CreateDirectory($bin) | Out-Null
    $receipt = '.package-sha256'
    if (Test-Path -LiteralPath $target) {
        if ((Get-Content -LiteralPath (Join-Path $target $receipt) -Raw).Trim() -ne $Sha256) { throw 'Installed version has a different digest' }
    } else {
        [IO.File]::WriteAllText((Join-Path $candidate $receipt), $Sha256)
        [IO.Directory]::Move($candidate, $target)
    }
    $launcher = Join-Path $target 'bin\gugu-server.cmd'
    $previous = if (Test-Path -LiteralPath "$root\current") { [IO.File]::ReadAllText("$root\current").Trim() }
    Invoke-Server $launcher @('prepare-install','--candidate',$target,'--channel',$Channel,'--activate')
    if ($env:GUGU_SERVER_DOWNLOAD_BASE) { [IO.File]::WriteAllText("$root\download-base", $base) }
    Copy-Item -LiteralPath "$target\bin\windows-task.ps1" -Destination $bin -Force
    $shim = Join-Path $bin "$command.cmd"
    [IO.File]::WriteAllText($shim, @'
@echo off
setlocal DisableDelayedExpansion
for %%I in ("%~dp0..") do set "GUGU_SERVER_HOME=%%~fI"
set "SELECTED="
set /p "SELECTED="<"%GUGU_SERVER_HOME%\current"
if not defined SELECTED exit /b 78
"%GUGU_SERVER_HOME%\versions\%SELECTED%\bin\gugu-server.cmd" %*
'@, [Text.Encoding]::ASCII)
    $userPath = [Environment]::GetEnvironmentVariable('Path','User')
    if (!$NoService -and ($userPath -split ';') -notcontains $bin) { [Environment]::SetEnvironmentVariable('Path', "$bin;$userPath", 'User') }
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$bin;$env:Path" }
    if (!$NoService) {
        if ($previous -and $previous -ne $Version) { Invoke-Server $shim @('stop') }
        Invoke-Server $shim @('service','install')
    }
    if (!$NoLogin -and !(Test-Path -LiteralPath "$root\account\data\server-session.enc")) { Invoke-Server $shim @('login') }
    Write-Output "Installed $command $Version. Check with $command status."
} finally {
    if ((Split-Path -Parent $stage) -eq $root -and (Split-Path -Leaf $stage) -match '^\.install-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
