import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { runScript, scriptGroupMembers, scriptTarget, setScriptDeviceTarget } from '../../../../apps/desktop/electron/server/run-script'
import { sshBatchArgs } from '../../../../apps/desktop/electron/server/ssh-batch'
import { SCRIPT_OUTPUT_MAX } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'

const DEVICE = '00000000-0000-4000-8000-0000000000aa'
const elsewhere = async () => false

describe('where an approved script runs (API 82)', () => {
  it('is this computer with no `on`, and for this computer\'s own device id', async () => {
    expect(await scriptTarget(null, elsewhere)).toBeNull()
    const here = vi.fn(async () => true)
    expect(await scriptTarget(`device:${DEVICE}`, here)).toBeNull()
    expect(here).toHaveBeenCalledExactlyOnceWith(DEVICE)
  })

  it('takes an ssh config name as one argument after `--`, never as an option or a command', async () => {
    const target = await scriptTarget('ssh:build-box.lan', elsewhere)
    expect(target).toEqual({ destination: 'build-box.lan', display: 'build-box.lan' })
    expect(sshBatchArgs(target!, 'bash -s', null).slice(-3)).toEqual(['--', 'build-box.lan', 'bash -s'])
    expect(await scriptTarget('ssh:me@10.0.0.2', elsewhere)).toMatchObject({ destination: 'me@10.0.0.2' })
    for (const name of ['', '-oProxyCommand=touch /tmp/x', '-F/tmp/config', 'a b', 'a\nb', 'a;b', '$(id)', 'a`id`', 'a|b', 'x'.repeat(254)]) {
      await expect(scriptTarget(`ssh:${name}`, elsewhere)).rejects.toMatchObject({ code: 'invalid' })
    }
  })

  it('reaches another device only over the SSH path this computer has to it', async () => {
    const tunnel = { destination: 'gugu@127.0.0.1', port: 5022, display: 'Studio', options: ['-F', 'none'] }
    const resolve = vi.fn(async (deviceId: string) => (deviceId === DEVICE ? tunnel : null))
    setScriptDeviceTarget(resolve)
    expect(await scriptTarget(`device:${DEVICE}`, elsewhere)).toBe(tunnel)
    await expect(scriptTarget('device:00000000-0000-4000-8000-0000000000bb', elsewhere)).rejects.toMatchObject({ code: 'unavailable' })
    await expect(scriptTarget('studio', elsewhere)).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('running one with bash -s on this computer', () => {
  const windows = process.platform === 'win32'
  it('feeds the script on stdin and returns its output and exit code', async () => {
    const run = await runScript(null, 'printf "rule\\t%s\\n" "$0"; echo warn >&2; exit 3\n')
    expect(run).toEqual({ code: 3, stdout: windows ? expect.stringMatching(/^rule\t.*bash(?:\.exe)?\n$/) : 'rule\tbash\n', stderr: 'warn\n', ended: 'exit' })
  }, 25_000)

  it('preserves an early exit even when the remaining input cannot fit in the pipe', async () => {
    const script = 'exit 3\n' + '#'.repeat(40 * 1024) + '\n'
    expect(await runScript(null, script)).toEqual({ code: 3, stdout: '', stderr: '', ended: 'exit' })
  }, 25_000)

  it.each(['timeout', 'too-much-output'] as const)('stops the background process on %s', async (ended) => {
    // MSYS replaces processes during fork. Test the Windows PID of Git's sleep, not its MSYS job number.
    const pidCommand = windows ? 'cat /proc/$!/winpid' : 'echo $!'
    const script = 'sleep 31 & ' + pidCommand + '\n' + (ended === 'timeout' ? 'wait\n' : 'yes 0 >&2\n')
    const started = Date.now()
    const timeout = windows ? 3_000 : 300
    const run = await runScript(null, script, ended === 'timeout' ? timeout : 20_000)
    expect(run.ended).toBe(ended)
    expect(Date.now() - started).toBeLessThan(windows ? 12_000 : 5_000)
    const pid = Number(run.stdout)
    expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)
    // The shell can close before its child exits. On Linux, kill(pid, 0) also succeeds for an unreaped zombie.
    await expect.poll(() => {
      try {
        process.kill(pid, 0)
        if (process.platform !== 'linux') return false
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
        return stat[stat.lastIndexOf(')') + 2] === 'Z'
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH'
      }
    }, { timeout: 2_000 }).toBe(true)
  }, 30_000)

  it('answers `timeout` when the script exited and left something holding its output, without throwing', async () => {
    const started = Date.now()
    // Job control gives the background job its own process group, on Linux and macOS alike (macOS has no `setsid`):
    // killing the script's group (already gone) finds nothing (ESRCH) and the job keeps the output open.
    const run = windows
      ? await runScript(null, 'sleep 31 &\necho left\n', 3_000)
      : await runScript(null, 'set -m\nsleep 4 &\necho left\n', 400)
    expect(run).toMatchObject({ ended: 'timeout', stdout: 'left\n' })
    expect(Date.now() - started).toBeLessThan(windows ? 12_000 : 3_000)
  }, 20_000)

  it('selects Windows PIDs from the owned MSYS group, including an orphan, never a concurrent group', () => {
    const table = [
      '    PID PPID PGID WINPID TTY UID STIME COMMAND',
      '    105    1  105   9000   ? 123 12:00 /usr/bin/bash',
      '    106    1  105   5000   ? 123 12:00 /usr/bin/sleep',
      '    107    1  107   2000   ? 123 12:00 /usr/bin/bash',
      '    108  107  107   3000   ? 123 12:00 /usr/bin/sleep',
    ].join('\r\n')
    expect(scriptGroupMembers(table, 9000)).toEqual([5000])
    expect(scriptGroupMembers(table, 5000)).toEqual([])
    expect(scriptGroupMembers(table, 105)).toEqual([])
  })

  it('asks for Git for Windows when only the WSL launcher is on PATH', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      for (const name of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)', 'LOCALAPPDATA']) vi.stubEnv(name, undefined)
      vi.stubEnv('Path', 'C:\\Windows\\System32')
      await expect(runScript(null, 'echo wsl\n')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('Git for Windows') })
    } finally {
      vi.unstubAllEnvs()
      platform.mockRestore()
    }
  })

  it('stops one that prints too much', async () => {
    const run = await runScript(null, 'yes 0123456789012345678901234567890123456789012345678901234567890123456789\n')
    expect(run.ended).toBe('too-much-output')
    expect(run.stdout.length).toBeGreaterThan(SCRIPT_OUTPUT_MAX)
    expect(run.stdout.length).toBeLessThan(SCRIPT_OUTPUT_MAX * 2)
  }, 25_000)
})
