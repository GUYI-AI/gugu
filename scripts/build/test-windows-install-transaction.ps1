param([string]$Helper = (Join-Path $PSScriptRoot '..\..\build-resources\nsis\install-transaction.ps1'), [string]$Entry = (Join-Path $PSScriptRoot '..\..\build-resources\nsis\invoke-transaction.ps1'))
# Run explicitly on Windows. Every registry key and directory belongs to this
# fixture; it does not install an application or touch a real user's registration.
$ErrorActionPreference = 'Stop'
$id = [Guid]::NewGuid().ToString('N')
$root = Join-Path ([IO.Path]::GetTempPath()) "gugu-install-fixture-$id"
$target = Join-Path $root '应用 with spaces'
$app = "gugu.fixture.$id"
$key = "Software\GuguInstallerFixture\$id\install"
$uninstall = "Software\GuguInstallerFixture\$id\uninstall"
$journal = "$target.gugu-install-$app"
$stage = "$target.new"
$powershell = (Get-Process -Id $PID).Path
$results = @()
$priorTemp = $env:TEMP; $priorTmp = $env:TMP
$priorEntry = $env:GUGU_INSTALLER_ENTRY; $priorHelper = $env:GUGU_INSTALLER_HELPER; $priorRequest = $env:GUGU_INSTALLER_REQUEST
$links = Join-Path $root 'links.ini'
$failLog = Join-Path $root 'installer\fixture.log'
$package = Join-Path $root 'app-x64.zip'
# The installer runs the helper from its plugin directory, next to NSIS's 32-bit System.dll; run it from such a directory.
$plugins = Join-Path $root 'plugins'
$oldLink = Join-Path $root 'old.lnk'
$newLink = Join-Path $root 'new-menu\new.lnk'
function Assert($condition, $message) { if (-not $condition) { throw $message } }
function Invoke-Phase($phase, [int]$expected = 0, $mode = 'CurrentUser') {
  $prior=$ErrorActionPreference
  try {
    $ErrorActionPreference='Continue' # Expected fault cases intentionally write native stderr.
    Push-Location $plugins
    $request = Join-Path $root 'request.ini'
    [IO.File]::WriteAllText($request, "[transaction]`r`nPhase=$phase`r`nTarget=$target`r`nAppId=$app`r`nExecutable=fixture.exe`r`nVersion=0.3.5`r`nInstallKey=$key`r`nUninstallKey=$uninstall`r`nMode=$mode`r`nLinkManifest=$links`r`nPackage=$package`r`nFailureLog=$failLog`r`n", [Text.Encoding]::Unicode)
    $env:GUGU_INSTALLER_ENTRY = $Entry
    $env:GUGU_INSTALLER_HELPER = $Helper
    $env:GUGU_INSTALLER_REQUEST = $request
    & $powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command '& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:GUGU_INSTALLER_ENTRY)))'
    $code=$LASTEXITCODE
  } finally { Pop-Location; $ErrorActionPreference=$prior }
  Assert ($code -eq $expected) "$phase returned $code, expected $expected"
}
# Backup names are fresh per transaction; the journal records each.
function Backup { (Get-Content -LiteralPath (Join-Path $journal 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json).roots[0].backup }
function Leftover-Backups { @(Get-ChildItem -LiteralPath $root -Force | Where-Object { $_.Name -like "$(Split-Path $target -Leaf).old-*" -or $_.Name -like '*.gugu-backup-*' }) }
function Payload($dir, $text) {
  New-Item -ItemType Directory -Path (Join-Path $dir 'resources\app') -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $dir 'fixture.exe'), $text)
  [IO.File]::WriteAllText((Join-Path $dir 'resources\app\package.json'), '{}')
}
function Registration($version) {
  New-Item -Path "HKCU:\$key" -Force | Out-Null
  New-Item -Path "HKCU:\$uninstall" -Force | Out-Null
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name InstallLocation -Value $target
  Set-ItemProperty -LiteralPath "HKCU:\$uninstall" -Name DisplayVersion -Value $version
}
try {
  New-Item -ItemType Directory -Path $root | Out-Null
  $env:TEMP = Join-Path $root 'temp'; $env:TMP = $env:TEMP
  New-Item -ItemType Directory -Path $env:TEMP | Out-Null
  New-Item -ItemType Directory -Path $plugins | Out-Null
  [IO.File]::WriteAllBytes((Join-Path $plugins 'System.dll'), [byte[]](@(0x4D, 0x5A) + @(0) * 126)) # not a .NET assembly
  [IO.File]::WriteAllText($links, "[links]`r`nold=$oldLink`r`nnew=$newLink`r`n", [Text.Encoding]::Unicode)
  $data = Join-Path $root 'user-data-must-survive'
  [IO.File]::WriteAllText($data, 'preserved')
  # The transaction fixture overrides FailureLog. Check the actual default separately without writing to a profile.
  $Executable = 'fixture-beta.exe'
  $params = [ScriptBlock]::Create([IO.File]::ReadAllText($Helper)).Ast.ParamBlock.Parameters
  $default = ($params | Where-Object { $_.Name.VariablePath.UserPath -eq 'FailureLog' }).DefaultValue
  Assert ((& ([ScriptBlock]::Create($default.Extent.Text))) -eq (Join-Path $env:LOCALAPPDATA 'gugu\installer\fixture-beta.log')) 'Failure log is not local to this user and channel'
  $results += 'default failure log belongs to this Windows user'
  Invoke-Phase prepare
  Payload $stage 'clean'
  Invoke-Phase commit
  Registration '0.3.5'
  Invoke-Phase finish
  Assert (-not (Test-Path -LiteralPath $journal)) 'Clean journal was not removed'
  $results += 'clean installation and Unicode path'

  [IO.File]::WriteAllText((Join-Path $target 'obsolete.js'), 'old')
  Registration '0.3.4'
  Invoke-Phase prepare
  Payload $stage 'upgrade'
  Invoke-Phase commit
  $backup = Backup
  Assert ($backup -match '\.old-[0-9a-f]{6}$') "Backup is not short and fresh: $backup"
  Assert (Test-Path -LiteralPath $backup) 'Old tree was not retained before registration'
  Assert (-not (Test-Path -LiteralPath (Join-Path $target 'obsolete.js'))) 'Old file leaked into new payload'
  Registration '0.3.5'
  Invoke-Phase finish
  Assert (-not (Test-Path -LiteralPath $backup)) 'Successful backup cleanup failed'
  $results += 'same-channel upgrade replaces the complete tree'

  Registration '0.3.4'
  Invoke-Phase prepare
  Payload $stage 'incomplete-extraction'
  Invoke-Phase rollback
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'upgrade') 'Extraction failure changed old application'
  $results += 'extraction failure cleanup'

  [IO.File]::WriteAllText($oldLink, 'original shortcut bytes')
  Invoke-Phase prepare
  Payload $stage 'not-registered'
  Invoke-Phase commit
  [IO.File]::WriteAllText($oldLink, 'new target')
  New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($newLink)) | Out-Null
  [IO.File]::WriteAllText($newLink, 'new shortcut')
  Invoke-Phase finish 2
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'upgrade') 'Registration failure lost old application'
  Assert ((Get-ItemProperty -LiteralPath "HKCU:\$uninstall").DisplayVersion -eq '0.3.4') 'Registration rollback failed'
  $results += 'failed registration restores old tree and registry'
  Assert (([IO.File]::ReadAllText($oldLink)) -eq 'original shortcut bytes') 'Original shortcut was not restored'
  Assert (-not(Test-Path $newLink)) 'Failed install left a new shortcut'
  Assert (-not(Test-Path ([IO.Path]::GetDirectoryName($newLink)))) 'Failed install left a new shortcut directory'
  $results += 'failed registration restores shortcut bytes and removes new links/directories'

  Invoke-Phase prepare
  Payload $stage 'interrupted'
  [IO.Directory]::Move($target, (Backup))
  Invoke-Phase prepare
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'upgrade') 'Crash recovery lost old application'
  Invoke-Phase rollback
  $results += 'crash between renames recovers on retry'

  Invoke-Phase prepare
  Payload $stage 'locked'
  $locked = [IO.File]::Open((Join-Path $target 'fixture.exe'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try { Invoke-Phase commit 3 } finally { $locked.Dispose() }
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'upgrade') 'Locked old application was changed'
  $results += 'locked old executable fails without losing installation'
  $failures = @(Get-Content -LiteralPath $failLog -Encoding UTF8 | ForEach-Object { $_ | ConvertFrom-Json })
  Assert ($failures.Count -eq 2) "Expected 2 recorded failures, found $($failures.Count)"
  Assert ($failures[0].phase -eq 'finish' -and $failures[0].error -match 'registration') 'Registration failure was not recorded'
  Assert ($failures[1].phase -eq 'commit' -and $failures[1].version -eq '0.3.5' -and $failures[1].cause) 'Locked-tree failure was not recorded with its cause'
  $results += 'every failure is recorded for the next app start; successes record nothing'

  # A journal written by an earlier installer names its backup "<root>.gugu-backup-<appId>"; it is still honoured.
  Invoke-Phase prepare
  $state = Get-Content -LiteralPath (Join-Path $journal 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $state.roots[0].backup = "$target.gugu-backup-$app"
  [IO.File]::WriteAllText((Join-Path $journal 'transaction.json'), ($state | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  Payload $stage 'legacy-backup'
  Invoke-Phase commit
  Assert (Test-Path -LiteralPath "$target.gugu-backup-$app") 'Legacy backup name was not used'
  Registration '0.3.5'
  Invoke-Phase finish
  Assert ((Leftover-Backups).Count -eq 0) 'Legacy backup was not cleaned'
  $results += 'a journal naming the earlier long backup is still committed and cleaned'

  # A backup that cannot be deleted is reported and left; it fails neither this install nor the next one.
  Invoke-Phase prepare
  Payload $stage 'residue'
  Invoke-Phase commit
  $stuck = Backup
  $hold = [IO.File]::Open((Join-Path $stuck 'fixture.exe'), 'Open', 'Read', 'None')
  try {
    Registration '0.3.5'
    Invoke-Phase finish
    Assert (-not (Test-Path -LiteralPath $journal)) 'Undeletable backup kept the journal'
    Assert (Test-Path -LiteralPath $stuck) 'Held backup vanished'
    $last = Get-Content -LiteralPath $failLog -Encoding UTF8 | Select-Object -Last 1 | ConvertFrom-Json
    Assert ($last.residue -eq $stuck -and $last.error -match 'left in place') 'Undeletable backup was not reported'
    Invoke-Phase prepare
    Payload $stage 'after-residue'
    Invoke-Phase commit
    Assert ((Backup) -ne $stuck) 'A new transaction reused the leftover backup'
    Registration '0.3.5'
    Invoke-Phase finish
    Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'after-residue') 'Install after a leftover backup failed'
  } finally { $hold.Dispose() }
  Remove-Item -LiteralPath $stuck -Recurse -Force
  $results += 'an undeletable backup is reported, left behind and never blocks an install'
  Assert ($failures[1].step -like "$target -> *") 'Locked-tree failure did not name the refused rename'
  Assert (@($failures[1].holders | Where-Object { $_ -match "^$PID .*\[handle .*fixture\.exe\]" }).Count -eq 1) "Locked-tree failure did not name this process as the holder: $($failures[1].holders -join ' | ')"
  $results += 'a refused rename names its step and the process holding the tree'

  # A process whose working directory is inside the old tree is a holder too, and is named as one.
  Invoke-Phase prepare
  Payload $stage 'cwd-held'
  $holder = Start-Process -FilePath $powershell -ArgumentList '-NoProfile','-Command','Start-Sleep 120' -WorkingDirectory (Join-Path $target 'resources') -WindowStyle Hidden -PassThru
  try { Invoke-Phase commit 3 } finally { Stop-Process -Id $holder.Id -Force; $holder.WaitForExit() }
  $last = Get-Content -LiteralPath $failLog -Encoding UTF8 | Select-Object -Last 1 | ConvertFrom-Json
  Assert (@($last.holders | Where-Object { $_ -match "^$($holder.Id) .*\[handle .*\\resources\]" }).Count -eq 1) "Working-directory holder was not named: $($last.holders -join ' | ')"
  $results += 'a process working inside the old tree is named as the holder'

  # A holder that lets go within the retry window (antivirus, indexer, an exiting process) no longer aborts the install.
  Invoke-Phase prepare
  Payload $stage 'transient'
  $brief = Start-Process -FilePath $powershell -ArgumentList '-NoProfile','-Command',"`$f=[IO.File]::Open('$(Join-Path $target 'fixture.exe')','Open','Read','Read'); Start-Sleep 4; `$f.Dispose()" -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 1500
  Invoke-Phase commit
  $brief.WaitForExit()
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'transient') 'Transient holder still aborted the commit'
  Registration '0.3.5'
  Invoke-Phase finish
  $results += 'a transient holder is waited out instead of aborting'

  # @@@extract-diagnostics - the package is extracted by the extract phase, which names a file it cannot write.
  $content = Join-Path $root 'package-content'
  Payload $content 'zipped'
  New-Item -ItemType Directory -Path (Join-Path $content 'resources\app\node_modules\deep\中文') -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $content 'resources\app\node_modules\deep\中文\index.js'), 'nested')
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($content, $package)
  Invoke-Phase prepare
  Invoke-Phase extract
  Invoke-Phase commit
  Registration '0.3.5'
  Invoke-Phase finish
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'zipped') 'Extracted package was not published'
  Assert (([IO.File]::ReadAllText((Join-Path $target 'resources\app\node_modules\deep\中文\index.js'))) -eq 'nested') 'Nested Unicode entry was not extracted'
  $results += 'the extract phase unpacks the package into the stage'

  function Hold-StageFile([int]$seconds) {
    $file = Join-Path $stage 'fixture.exe'
    $p = Start-Process -FilePath $powershell -ArgumentList '-NoProfile','-Command',"`$f=[IO.File]::Open('$file','OpenOrCreate','ReadWrite','None'); Start-Sleep $seconds; `$f.Dispose()" -WindowStyle Hidden -PassThru
    for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath $file); $i++) { Start-Sleep -Milliseconds 100 }
    Start-Sleep -Milliseconds 500
    return $p
  }
  # A writer blocked briefly (antivirus scanning a fresh file) is retried, not fatal.
  Invoke-Phase prepare
  $brief = Hold-StageFile 2
  Invoke-Phase extract
  $brief.WaitForExit()
  Invoke-Phase commit
  Invoke-Phase finish
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'zipped') 'Briefly blocked file was not extracted'
  $results += 'a file blocked briefly during extraction is retried'

  # A writer blocked for good fails the install naming the file, the cause and the holding process; nothing is lost.
  Invoke-Phase prepare
  $blocker = Hold-StageFile 120
  try { Invoke-Phase extract 5 } finally { Stop-Process -Id $blocker.Id -Force; $blocker.WaitForExit() }
  $last = Get-Content -LiteralPath $failLog -Encoding UTF8 | Select-Object -Last 1 | ConvertFrom-Json
  Assert ($last.phase -eq 'extract' -and $last.step -eq "extract $(Join-Path $stage 'fixture.exe')") "Blocked extraction did not name the file: $($last.step)"
  Assert ($last.error -match 'after 6 attempts' -and $last.error -match "Held by: powershell\.exe \(pid $($blocker.Id)\)") "Blocked extraction did not name the cause and holder: $($last.error)"
  Assert (@($last.holders | Where-Object { $_ -match "^$($blocker.Id) " }).Count -ge 1) "Blocked extraction did not record the holder: $($last.holders -join ' | ')"
  Invoke-Phase rollback  # the held file kept the stage; the journal recovers it once the holder is gone
  Assert (-not (Test-Path -LiteralPath $stage) -and -not (Test-Path -LiteralPath $journal)) 'Blocked extraction left a stage or journal behind'
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'zipped') 'Blocked extraction changed the installed application'
  $results += 'a file blocked for good fails extraction naming the file, cause and holder'

  # NSIS may recreate a missing destination before prepare recovers a journal.
  Invoke-Phase prepare
  Payload $stage 'not-published'
  [IO.Directory]::Move($target, (Backup))
  New-Item -ItemType Directory -Path $target | Out-Null
  Invoke-Phase prepare
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'zipped') 'Empty recreated target blocked recovery'
  Invoke-Phase rollback
  $results += 'a missing destination recovers through the empty directory NSIS recreated'

  # A failed import may leave a previously existing key absent. Retrying rollback
  # must import it, rather than treating delete-of-a-missing-key as a new failure.
  Invoke-Phase prepare
  Payload $stage 'registration-retry'
  Invoke-Phase commit
  $state = Get-Content -LiteralPath (Join-Path $journal 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $snapshot = Join-Path $journal $state.registry[0].file
  $original = [IO.File]::ReadAllBytes($snapshot)
  [IO.File]::WriteAllText($snapshot, 'not a registry file')
  Invoke-Phase rollback 2
  Assert (-not (Test-Path -LiteralPath "HKCU:\$key")) 'Failed import did not reach the missing-key recovery case'
  [IO.File]::WriteAllBytes($snapshot, $original)
  Invoke-Phase rollback
  Assert ((Get-ItemProperty -LiteralPath "HKCU:\$uninstall").DisplayVersion -eq '0.3.5') 'Registration import was not retryable'
  Assert (-not (Test-Path -LiteralPath $journal)) 'Retried rollback left its journal'
  $results += 'registration rollback retries after delete succeeds and import fails'

  Invoke-Phase prepare
  Payload $stage 'committed'
  Invoke-Phase commit
  Registration '0.3.5'
  $persisted = Get-Content -LiteralPath (Join-Path $journal 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $persisted.completed = $true
  [IO.File]::WriteAllText((Join-Path $journal 'transaction.json'), ($persisted | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  Remove-Item -LiteralPath (Join-Path $target '.gugu-install-transaction')
  Invoke-Phase finish
  Assert (-not (Test-Path -LiteralPath $journal)) 'Committed cleanup retry left its journal'
  Assert (([IO.File]::ReadAllText((Join-Path $target 'fixture.exe'))) -eq 'committed') 'Committed cleanup retry rolled back the new application'
  $results += 'committed cleanup resumes after marker deletion'

  # Real PE product metadata distinguishes an unregistered Gugu residue from an
  # arbitrary file merely named like its executable. Compile a private fixture;
  # do not depend on an installed Gugu application or its real registration.
  $ownedExe = Join-Path $root 'owned-payload.exe'
  Add-Type -TypeDefinition '[assembly:System.Reflection.AssemblyCompany("Gugu")][assembly:System.Reflection.AssemblyProduct("Gugu")] public class GuguFixturePayload { public static void Main() {} }' -OutputAssembly $ownedExe -OutputType ConsoleApplication
  Remove-Item -LiteralPath "HKCU:\$key","HKCU:\$uninstall" -Recurse
  Remove-Item -LiteralPath $target -Recurse -Force
  New-Item -ItemType Directory -Path (Join-Path $target 'resources\app') -Force | Out-Null
  Copy-Item $ownedExe (Join-Path $target 'fixture.exe')
  [IO.File]::WriteAllText((Join-Path $target 'resources\app\package.json'), '{"name":"gugu","productName":"Gugu","version":"0.3.4","main":"apps/desktop/dist-electron/main.js"}')
  $ownedHash = (Get-FileHash (Join-Path $target 'fixture.exe')).Hash
  Invoke-Phase prepare
  Payload $stage 'unregistered-replacement'
  Invoke-Phase commit
  Invoke-Phase finish 2 # Deliberately omit registration to exercise recovery.
  Assert ((Get-FileHash (Join-Path $target 'fixture.exe')).Hash -eq $ownedHash) 'Adopted residue was not restored'
  Assert (-not (Test-Path "HKCU:\$key") -and -not (Test-Path "HKCU:\$uninstall")) 'Adoption rollback invented registration'
  Invoke-Phase prepare
  Payload $stage 'recovered-residue'
  Invoke-Phase commit
  Registration '0.3.5'
  Invoke-Phase finish
  Assert ((Leftover-Backups).Count -eq 0 -and -not (Test-Path $journal)) 'Adopted residue left a transaction'
  $results += 'unregistered Gugu residue installs transactionally and restores absent registration on failure'

  Remove-Item -LiteralPath "HKCU:\$key","HKCU:\$uninstall" -Recurse
  Remove-Item -LiteralPath $target -Recurse -Force
  New-Item -ItemType Directory -Path $target | Out-Null
  Copy-Item $ownedExe (Join-Path $target 'fixture.exe')
  Invoke-Phase prepare # A partial old application can have lost its manifest.
  Invoke-Phase rollback
  $results += 'partial residue with authentic Gugu product identity is recognized without a manifest'

  # An older installer kept its stage inside the journal and recorded none; recovery removes it with the journal.
  Invoke-Phase prepare
  $state = Get-Content -LiteralPath (Join-Path $journal 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $state.PSObject.Properties.Remove('stage')
  [IO.File]::WriteAllText((Join-Path $journal 'transaction.json'), ($state | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  Remove-Item -LiteralPath $stage -Recurse -Force
  Payload (Join-Path $journal 'stage') 'legacy-stage'
  Invoke-Phase prepare
  Assert (-not (Test-Path -LiteralPath (Join-Path $journal 'stage'))) 'Legacy in-journal stage survived recovery'
  Assert (Test-Path -LiteralPath $stage) 'Recovery from a legacy journal did not stage beside the target'
  Invoke-Phase rollback
  Assert (-not (Test-Path -LiteralPath $stage) -and -not (Test-Path -LiteralPath $journal)) 'Rollback left the stage or journal'
  $results += 'a journal from an installer that staged inside it is still recovered'

  New-Item -ItemType Directory -Path $stage | Out-Null
  [IO.File]::WriteAllText((Join-Path $stage 'keep.txt'), 'not ours')
  Invoke-Phase prepare 2
  Assert ([IO.File]::ReadAllText((Join-Path $stage 'keep.txt')) -eq 'not ours') 'Unclaimed stage folder was changed'
  Assert (-not (Test-Path -LiteralPath $journal)) 'Unclaimed stage folder created a transaction'
  Remove-Item -LiteralPath $stage -Recurse -Force
  $results += 'a staging folder no journal claims is preserved'

  [IO.File]::WriteAllText((Join-Path $target 'fixture.exe'), 'unrelated same-named file')
  [IO.File]::WriteAllText((Join-Path $target 'keep.txt'), 'unrelated bytes')
  $foreignHash = (Get-FileHash (Join-Path $target 'fixture.exe')).Hash
  Invoke-Phase prepare 4
  Assert ((Get-FileHash (Join-Path $target 'fixture.exe')).Hash -eq $foreignHash) 'Foreign executable-name collision was changed'
  Assert (-not (Test-Path $journal)) 'Foreign target created a transaction'
  $last = Get-Content -LiteralPath $failLog -Encoding UTF8 | Select-Object -Last 1 | ConvertFrom-Json
  Assert ($last.error -match 'choose a new empty installation folder') 'Foreign target lacks an actionable instruction'
  $results += 'unrelated files including a same-named fake executable are preserved with actionable failure'

  Copy-Item $ownedExe (Join-Path $target 'fixture.exe') -Force
  New-Item -ItemType Directory -Path (Join-Path $target 'resources\app') -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $target 'resources\app\package.json'), '{"name":"another-app","productName":"Gugu","version":"0.3.4","main":"apps/desktop/dist-electron/main.js"}')
  Invoke-Phase prepare 4
  Assert ([IO.File]::ReadAllText((Join-Path $target 'keep.txt')) -eq 'unrelated bytes') 'Contradictory manifest caused deletion'
  $results += 'a surviving manifest must agree with the executable identity'
  # Moving to all users removes the current-user copy's shortcuts. Writing the machine registration needs elevation.
  if (([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')) {
    Remove-Item -LiteralPath $target -Recurse -Force
    Payload $target 'current-user'
    Registration '0.3.4'
    $name = "gugu-fixture-$id"
    Set-ItemProperty -LiteralPath "HKCU:\$key" -Name ShortcutName -Value $name
    $userLinks = @('DesktopDirectory','Programs' | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) "$name.lnk" })
    $userLinks | ForEach-Object { [IO.File]::WriteAllText($_, 'current-user shortcut') }
    function Machine-Registration {
      New-Item -Path "HKLM:\$key" -Force | Out-Null
      New-Item -Path "HKLM:\$uninstall" -Force | Out-Null
      Set-ItemProperty -LiteralPath "HKLM:\$key" -Name InstallLocation -Value $target
      Set-ItemProperty -LiteralPath "HKLM:\$uninstall" -Name DisplayVersion -Value '0.3.5'
    }
    Invoke-Phase prepare 0 all
    Payload $stage 'all-users'
    Invoke-Phase commit 0 all
    Invoke-Phase finish 2 all # No machine registration: the current-user copy stays as it was.
    Assert (@($userLinks | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 2) 'Failed all-users install lost current-user shortcuts'
    Invoke-Phase prepare 0 all
    Payload $stage 'all-users'
    Invoke-Phase commit 0 all
    Machine-Registration
    Invoke-Phase finish 0 all
    Assert (@($userLinks | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0) 'Superseded current-user shortcuts remain'
    $results += 'moving to all users removes the current-user shortcuts, and only on success'
  }
  Assert (([IO.File]::ReadAllText($data)) -eq 'preserved') 'User data changed'
  $results += 'user data remains intact'
  $results | ConvertTo-Json
} finally {
  $env:TEMP = $priorTemp; $env:TMP = $priorTmp
  $env:GUGU_INSTALLER_ENTRY = $priorEntry; $env:GUGU_INSTALLER_HELPER = $priorHelper; $env:GUGU_INSTALLER_REQUEST = $priorRequest
  Remove-Item -LiteralPath "HKCU:\Software\GuguInstallerFixture\$id","HKLM:\Software\GuguInstallerFixture\$id" -Recurse -Force -ErrorAction SilentlyContinue
  if ($userLinks) { Remove-Item -LiteralPath $userLinks -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
