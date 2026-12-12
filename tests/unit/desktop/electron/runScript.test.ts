import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { runScript, scriptTarget, setScriptDeviceTarget } from '../../../../apps/desktop/electron/server/run-script'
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
  it('feeds the script on stdin and returns its output and exit code', async () => {
    expect(await runScript(null, 'printf "rule\\t%s\\n" "$0"; echo warn >&2; exit 3\n')).toEqual({ code: 3, stdout: 'rule\tbash\n', stderr: 'warn\n', ended: 'exit' })
  })

  it('stops one that runs too long, and what it started with it', async () => {
    const started = Date.now()
    const run = await runScript(null, 'sleep 31 & echo $!; sleep 30\n', 300)
    expect(run.ended).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(5_000)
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
  })

  it('answers `timeout` when the script exited and left something holding its output, without throwing', async () => {
    const started = Date.now()
    // Job control gives the background job its own process group, on Linux and macOS alike (macOS has no `setsid`):
    // killing the script's group (already gone) finds nothing (ESRCH) and the job keeps the output open.
    const run = await runScript(null, 'set -m\nsleep 4 &\necho left\n', 400)
    expect(run).toMatchObject({ ended: 'timeout', stdout: 'left\n' })
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  it('runs nothing on a Windows computer', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    await expect(runScript(null, 'echo wsl\n')).rejects.toMatchObject({ code: 'unavailable' })
    platform.mockRestore()
  })

  it('stops one that prints too much', async () => {
    const run = await runScript(null, 'yes 0123456789012345678901234567890123456789012345678901234567890123456789\n')
    expect(run.ended).toBe('too-much-output')
    expect(run.stdout.length).toBeGreaterThan(SCRIPT_OUTPUT_MAX)
    expect(run.stdout.length).toBeLessThan(SCRIPT_OUTPUT_MAX * 2)
  })
})
