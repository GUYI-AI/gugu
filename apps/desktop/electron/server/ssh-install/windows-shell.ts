import { serverNames } from '../server-names'
import { PROBE_BEGIN, PROBE_END } from './logic'

export function windowsPowerShell(script: string): string {
  const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n${script}`, 'utf16le').toString('base64')
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`
}

function windowsRoot(channel: string): string {
  return `$root = Join-Path $env:USERPROFILE '${serverNames(channel).homeDir}'`
}

export function windowsProbeCommand(channel: string): string {
  return windowsPowerShell(`
${windowsRoot(channel)}
$version = Get-CimInstance Win32_OperatingSystem
$processor = Get-CimInstance Win32_Processor | Select-Object -First 1
$nativeArch = switch ($processor.Architecture) { 9 { 'x64' } 12 { 'arm64' } default { 'unknown' } }
$openSsh = Join-Path $env:WINDIR 'System32\\OpenSSH\\sshd.exe'
if ($version.Version -notlike '10.0.*' -or [int]$version.BuildNumber -lt 17763 -or !(Test-Path -LiteralPath $openSsh)) { exit 4 }
if (!(Get-Service sshd -ErrorAction SilentlyContinue)) { exit 4 }
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))
'${PROBE_BEGIN}'
'os=Windows'
"arch=$nativeArch"
"distro=$($version.Caption) ($($version.BuildNumber))"
"hostname=$env:COMPUTERNAME"
"user=$env:USERNAME"
"freekb=$([long][Math]::Floor($drive.AvailableFreeSpace / 1KB))"
'fetcher=curl'
$launcher = Join-Path $root 'gugu-server.ps1'
if (Test-Path -LiteralPath $launcher) {
  $installed = [IO.File]::ReadAllText((Join-Path $root 'current')).Trim()
  "installed=$installed"
  'grant=1'
  $protocol = & $launcher protocol
  "protocol_exit=$LASTEXITCODE"
  if ($LASTEXITCODE -eq 0) { "protocol=$protocol" }
  $status = & $launcher status --json
  "status_exit=$LASTEXITCODE"
  $status
}
'${PROBE_END}'
`)
}
