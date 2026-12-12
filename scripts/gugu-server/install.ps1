param(
  [ValidatePattern('^[a-z][a-z0-9-]*$')][string]$Channel = 'stable',
  [string]$ManifestUrl,
  [string]$DownloadBase = 'https://download.gugu.nextmind.space/releases/server',
  [string]$Package,
  [string]$Version,
  [string]$Sha256
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$suffix = if ($Channel -eq 'stable') { '' } else { '-' + $Channel }
$root = Join-Path $env:USERPROFILE ('.gugu-server' + $suffix)
$versions = Join-Path $root 'versions'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$rootItem = Get-Item -LiteralPath $root -Force -ErrorAction SilentlyContinue
if ($rootItem -and ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'The Windows server installation directory must be a real directory.'
}
if (!$rootItem) {
  $security = New-Object Security.AccessControl.DirectorySecurity
  $security.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($identity.User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $rule = New-Object Security.AccessControl.FileSystemAccessRule(
      $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $security.AddAccessRule($rule)
  }
  [IO.Directory]::CreateDirectory($root, $security) | Out-Null
}
$scratch = Join-Path $root ('.install-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($scratch) | Out-Null
$downloaded = !$Package
try {
  if ($downloaded) {
    if (!$ManifestUrl) { $ManifestUrl = $DownloadBase.TrimEnd('/') + '/' + $Channel + '/windows-x64.txt' }
    try {
      $manifest = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 25 -Uri $ManifestUrl).Content.Trim() -split '\s+'
      if ($manifest.Length -ne 3) { throw 'Invalid Windows server manifest.' }
      $Version, $Sha256, $url = $manifest
      $Package = Join-Path $scratch 'server.tar.gz'
      $transfer = Start-Process -FilePath 'curl.exe' -ArgumentList @(
        '-fLsS', '--connect-timeout', '15', '--speed-limit', '1', '--speed-time', '35',
        '-o', ('"' + $Package + '"'), ('"' + ([uri]$url).AbsoluteUri + '"')) -NoNewWindow -PassThru
      while (!$transfer.WaitForExit(1000)) {
        if ([IO.File]::Exists($Package)) { '__GUGU_BYTES__=' + ([IO.FileInfo]$Package).Length }
      }
      if ($transfer.ExitCode) { throw 'Windows server download failed.' }
    } catch {
      '__GUGU_NO_INTERNET__'
      exit 3
    }
  }
  if ($Version -cnotmatch '^[0-9][A-Za-z0-9._-]{0,63}$' -or $Sha256 -cnotmatch '^[0-9a-f]{64}$') {
    throw 'Invalid Windows server package identity.'
  }
  if ((Get-FileHash -LiteralPath $Package -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Sha256) {
    throw 'The Windows server package SHA-256 does not match the release manifest.'
  }
  $env:GUGU_SERVER_HOME = $root
  $target = Join-Path $versions $Version
  [IO.Directory]::CreateDirectory($versions) | Out-Null
  $layout = "gugu-server-$Version-windows-x64"
  $executable = 'bin/gugu-server.ps1'
  if (!(Test-Path -LiteralPath $target)) {
    & tar.exe -xzf $Package -C $scratch
    if ($LASTEXITCODE) { throw 'Could not extract the Windows server package.' }
    $source = Join-Path $scratch $layout
    & (Join-Path $source $executable) selftest
    if ($LASTEXITCODE) { throw 'The Windows server package self-test failed.' }
    [IO.Directory]::Move($source, $target)
  }
  $candidate = Join-Path $target $executable
  & $candidate prepare-install --channel $Channel
  if ($LASTEXITCODE) { throw 'The package backend does not match this installation.' }
  $pointer = Join-Path $root 'current'
  $next = Join-Path $scratch 'current'
  $stableLauncher = @'
$ErrorActionPreference = 'Stop'
$env:GUGU_SERVER_HOME = $PSScriptRoot
$version = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'current')).Trim()
if ($version -cnotmatch '^[0-9][A-Za-z0-9._-]{0,63}$') { throw 'Invalid current server version.' }
& (Join-Path $PSScriptRoot ('versions/' + $version + '/bin/gugu-server.ps1')) @args
exit $LASTEXITCODE
'@
  $launcher = Join-Path $root 'gugu-server.ps1'
  if (!(Test-Path -LiteralPath $launcher)) { [IO.File]::WriteAllText($launcher, $stableLauncher) }
  $service = Join-Path $root 'windows-service.ps1'
  if (!(Test-Path -LiteralPath $service)) {
    [IO.File]::Copy((Join-Path $target 'bin/windows-service.ps1'), $service)
  }
  [IO.File]::WriteAllText((Join-Path $root 'download-base'), $DownloadBase)
  [IO.File]::WriteAllText($next, $Version + "`n")
  if ([IO.File]::Exists($pointer)) { [IO.File]::Replace($next, $pointer, $null) }
  else { [IO.File]::Move($next, $pointer) }
  "__GUGU_MANIFEST__=$Version"
} finally {
  Remove-Item -LiteralPath $scratch -Recurse -Force
}
