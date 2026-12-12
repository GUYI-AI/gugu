# The scheduled action outlives the selected package. Resolve current after every exit.
[CmdletBinding()]
param([Parameter(Mandatory,Position=0)][ValidateSet('Install','Start','Status','Uninstall','Run')][string]$Action)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env:GUGU_SERVER_HOME = $root
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$channel = (Get-Content -LiteralPath (Join-Path $root 'channel') -Raw).Trim()
if ($channel -notmatch '^[a-z][a-z0-9-]*$') { throw 'Invalid server channel' }
$name = "Gugu-server-$channel-$($identity.User.Value)"
$stopped = Join-Path $root 'data\stopped'

if ($Action -eq 'Run') {
    $env:GUGU_SERVER_SUPERVISED = 'windows-task'
    $log = Join-Path $root 'data\logs\service.log'
    [IO.Directory]::CreateDirectory((Split-Path -Parent $log)) | Out-Null
    $env:GUGU_TASK_LOG = $log
    while (!(Test-Path -LiteralPath $stopped)) {
        $version = [IO.File]::ReadAllText((Join-Path $root 'current')).Trim()
        if ($version -notmatch '^[0-9][0-9a-zA-Z.-]{0,63}$') { throw 'Invalid selected version' }
        $env:GUGU_TASK_COMMAND = Join-Path $root "versions\$version\bin\gugu-server.cmd"
        if (!(Test-Path -LiteralPath $env:GUGU_TASK_COMMAND -PathType Leaf)) { throw 'Selected launcher is missing' }
        # cmd owns redirection so both streams stay byte-for-byte UTF-8 on PowerShell 5.1.
        & "$env:SystemRoot\System32\cmd.exe" /d /v:off /s /c '""%GUGU_TASK_COMMAND%" run >>"%GUGU_TASK_LOG%" 2>&1"'
        $code = $LASTEXITCODE
        if ($code -in 0,4,78,79,130,143) { break }
        if ($code -ne 75) { Start-Sleep -Seconds 5 }
    }
    exit 0
}

$env:PSModulePath = Join-Path $PSHOME 'Modules'
$exe = Join-Path $PSHOME 'powershell.exe'
$arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $PSCommandPath + '" Run'
$task = Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name
if ($task -and ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or $task.Actions[0].Arguments -ne $arguments)) {
    if ($Action -eq 'Status') { Write-Output 'Not installed for this directory'; exit 0 }
    throw "Refusing to change a task owned by another installation: $name"
}
if ($Action -eq 'Status') {
    if ($task) { Write-Output "$name ($($task.State))" } else { Write-Output 'Not installed' }
    exit 0
}
if ($Action -eq 'Uninstall') {
    if ($task) { Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false }
    exit 0
}
if ($Action -eq 'Install') {
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Run service install in an elevated PowerShell under the same Windows account.'
    }
    $launch = New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
    # Only Task Scheduler retains the logon. No password in the action, arguments, files or environment.
    $secret = Read-Host "Windows password for $($identity.Name) (not PIN), for Task Scheduler" -AsSecureString
    try {
        $user = [PSCredential]::new($identity.Name, $secret)
        Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $launch -Trigger $trigger -Settings $settings -User $identity.Name -Password ($user.GetNetworkCredential().Password) -RunLevel Limited -Force | Out-Null
    } finally {
        $secret.Dispose()
        $user = $null
    }
} elseif (!$task) { throw 'No startup task registered. Run service install first.' }
Start-ScheduledTask -TaskName $name -TaskPath '\'
