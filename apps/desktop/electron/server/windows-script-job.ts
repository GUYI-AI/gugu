import { windowsSystemProgram } from '@gugu/core/local/childProcess'
import { findWindowsGitBash } from '../sessionpage/terminal-shell'

// @@@git-bash-job - MSYS replaces processes while forking. Even taskkill /T on a live bash can miss a sleep
// whose intermediate parent has already exited. Put the launcher in its own job *before* starting Git Bash.
// Only the launcher owns the non-inheritable handle. Stopping it closes the job and ends every descendant.
// PowerShell runs fixed setup only. Neither the executable path nor any approved text is evaluated as PowerShell.
const launcher = `
$ErrorActionPreference = 'Stop'
Add-Type -Name ScriptJob -Namespace Gugu -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError=true)]
static extern IntPtr CreateJobObject(IntPtr attributes, string name);
[DllImport("kernel32.dll", SetLastError=true)]
static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int size);
[DllImport("kernel32.dll", SetLastError=true)]
static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
public static void Enter() {
    var job = CreateJobObject(IntPtr.Zero, null);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION starts with two 64-bit times followed by LimitFlags.
    var limits = new byte[IntPtr.Size == 8 ? 144 : 112];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, limits, limits.Length) ||
        !AssignProcessToJobObject(job, System.Diagnostics.Process.GetCurrentProcess().Handle))
        throw new System.ComponentModel.Win32Exception();
}
'@
[Gugu.ScriptJob]::Enter()
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $env:GUGU_SCRIPT_BASH
Remove-Item Env:GUGU_SCRIPT_BASH
$start.Arguments = '-s'
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $start.RedirectStandardOutput = $start.RedirectStandardError = $true
$bash = [System.Diagnostics.Process]::Start($start)
$out = $bash.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
$err = $bash.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
[Console]::OpenStandardInput().CopyTo($bash.StandardInput.BaseStream)
$bash.StandardInput.Close()
$bash.WaitForExit()
$out.Wait()
$err.Wait()
exit $bash.ExitCode
`

export function windowsScriptJob() {
  const bash = findWindowsGitBash(process.env)
  if (!bash) return null
  return {
    command: windowsSystemProgram('WindowsPowerShell/v1.0/powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher],
    env: { ...process.env, GUGU_SCRIPT_BASH: bash },
  }
}
