param(
  [Parameter(Mandatory=$true)][ValidateSet('install','run','remove','start','status')][string]$Action,
  [ValidateSet('password','logon')][string]$Startup = 'logon'
)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$root = $PSScriptRoot
$taskName = 'GuguServer-' + $identity.User.Value + '-' + (Split-Path -Leaf $root)
$powershell = Join-Path $PSHOME 'powershell.exe'

switch ($Action) {
  'install' {
    $taskAction = New-ScheduledTaskAction -Execute $powershell -Argument (
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Action run')
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
      -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
      -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    if ($Startup -eq 'password') {
      $trigger = New-ScheduledTaskTrigger -AtStartup
      $definition = New-ScheduledTask -Action $taskAction -Trigger $trigger -Settings $settings
      $password = [Console]::In.ReadToEnd()
      if (!$password) { exit 17 }
      try {
        Register-ScheduledTask -TaskName $taskName -InputObject $definition -User $identity.Name `
          -Password $password -Force | Out-Null
      } catch {
        # Win32 ERROR_LOGON_FAILURE. Never print a credential-bearing invocation or exception.
        if ($_.Exception.HResult -eq -2147023570 -or $_.FullyQualifiedErrorId -match '0x8007052e') { exit 17 }
        [Console]::Error.WriteLine('Could not register the Windows startup task.')
        exit 1
      } finally {
        $password = $null
      }
    } else {
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
      $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
      Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $trigger -Settings $settings `
        -Principal $principal -Force | Out-Null
    }
    exit 0
  }
  'run' {
    $env:GUGU_SERVER_HOME = $root
    $env:GUGU_SERVER_SUPERVISED = 'task-scheduler'
    $env:GUGU_SERVER_BOOT_ID = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString()
    $logs = Join-Path $root 'data/logs'
    [IO.Directory]::CreateDirectory($logs) | Out-Null
    do {
      & (Join-Path $root 'gugu-server.ps1') run *>> (Join-Path $logs 'service.log')
      $code = $LASTEXITCODE
    } while ($code -eq 75)
    exit $code
  }
  'start' {
    Start-ScheduledTask -TaskName $taskName
    exit 0
  }
  'remove' {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task) {
      Stop-ScheduledTask -InputObject $task
      Unregister-ScheduledTask -InputObject $task -Confirm:$false
    }
    exit 0
  }
  'status' {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task) { $task.Principal.LogonType }
    exit 0
  }
}
