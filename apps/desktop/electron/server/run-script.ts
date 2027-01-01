/**
 * API 82 `gugu.runScript`: one script the person approved, fed to `bash -s` on this computer or over the SSH path it has
 * to another machine. The script never says where it runs. Neither its text nor its output is logged.
 */
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from '@gugu/core/local/childProcess'
import { processAlive, spawnOwnedChild, taskkillTree, type OwnedChild } from '@gugu/session-core/exec'
import { findWindowsScriptBash } from '../sessionpage/terminal-shell'
import { SCRIPT_OUTPUT_MAX, SCRIPT_TIMEOUT_MS, type AppScriptRun } from '../../src/session/shared/extensions/bridge-protocol'
import { appDeviceId } from '../../src/session/shared/extensions/machine-call'
import { sshBatchArgs } from './ssh-batch'
import type { SshTarget } from './ssh-install/logic'

/** A name out of the person's ssh config: one word, never an option, a command or a second argument. */
const SSH_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/
const refuse = (code: 'invalid' | 'unavailable', message: string) => Object.assign(new Error(message), { code })

let deviceTarget: (deviceId: string) => Promise<SshTarget | null> = () => Promise.resolve(null)
/** Main says how a device is reached over SSH (its remote-SSH mapping or its tunnel): `sshTargetOfDevice`. */
export const setScriptDeviceTarget = (resolve: typeof deviceTarget): void => { deviceTarget = resolve }

/** Where `on` is: null for this computer, else the SSH target. A device with no SSH path from here is not reached another way. */
export async function scriptTarget(on: string | null, isThisDevice: (deviceId: string) => Promise<boolean>): Promise<SshTarget | null> {
  if (on === null) return null
  if (on.startsWith('ssh:')) {
    const name = on.slice(4)
    if (!SSH_NAME.test(name)) throw refuse('invalid', 'runScript: an SSH machine name is one word of letters, digits, ".", "_", "-" and "@"')
    return { destination: name, display: name }
  }
  const deviceId = appDeviceId(on)
  if (await isThisDevice(deviceId)) return null
  const target = await deviceTarget(deviceId)
  if (!target) throw refuse('unavailable', 'That computer is not reachable over SSH from this one')
  return target
}

export function runScript(target: SshTarget | null, script: string, timeoutMs = SCRIPT_TIMEOUT_MS): Promise<AppScriptRun> {
  const localWindows = process.platform === 'win32' && !target
  const bash = localWindows ? findWindowsScriptBash(process.env) : 'bash'
  if (!bash) return Promise.reject(refuse('unavailable', 'Install Git for Windows to run scripts on this computer.'))
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => reject(refuse('unavailable', error.message))
    const command = target ? 'ssh' : bash
    const args = target ? sshBatchArgs(target, 'bash -s', null) : ['-s']
    const owned = spawnOwnedChild(command, args, {
      stdio: 'pipe', detached: true, onError: fail,
    })
    const { child } = owned
    const run: AppScriptRun = { code: null, stdout: '', stderr: '', ended: 'exit' }
    const stop = (ended: AppScriptRun['ended']) => {
      if (run.ended !== 'exit') return
      run.ended = ended
      clearTimeout(timer)
      const closePipes = () => {
        child.stdout.destroy()
        child.stderr.destroy()
      }
      // Keep draining while ps takes its snapshot. A broken pipe could let Bash exit before we identify its group.
      if (localWindows) void stopWindowsScript(bash, owned).finally(closePipes).then(() => resolve({ ...run, code: child.exitCode }), fail)
      else {
        owned.kill('SIGKILL')
        closePipes()
      }
    }
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    for (const name of ['stdout', 'stderr'] as const) {
      child[name].setEncoding('utf8').on('data', (chunk: string) => {
        if (run.ended !== 'exit') return
        run[name] += chunk
        if (run.stdout.length + run.stderr.length > SCRIPT_OUTPUT_MAX) stop('too-much-output')
      })
    }
    child.stdin.on('error', () => undefined)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (!localWindows || run.ended === 'exit') resolve({ ...run, code })
    })
    // Prefer Git's find over System32's find.exe and wait for background work until the same deadline.
    if (localWindows) child.stdin.write('export PATH=/usr/bin:$PATH\ntrap wait EXIT\n')
    child.stdin.end(script)
  })
}

// @@@git-bash-stop - MSYS replaces processes while forking. Even taskkill /T on a live Bash can miss a
// sleep whose intermediate parent exited. Only at the limit, ask that Git installation for its group.
// The leading columns of MSYS ps -a are PID, PPID, PGID, WINPID. Never use an MSYS PID with taskkill.
export function scriptGroupMembers(table: string, pid: number): number[] {
  const rows = table.split('\n').map(line => line.trim().split(/\s+/, 4).map(Number))
  const root = rows.find(([id, , group, win]) => win === pid && id === group && group > 0)
  if (!root) return []
  return rows.filter(([, , group, win]) => group === root[2] && win !== pid && Number.isSafeInteger(win) && win > 0)
    .map(([, , , win]) => win)
}

async function stopWindowsScript(bash: string, owned: OwnedChild): Promise<void> {
  const { child } = owned
  const { pid } = child
  if (!pid) return
  try {
    const ps = win32.join(win32.dirname(bash), 'ps.exe')
    const { stdout } = await promisify(execFile)(ps, ['-a'], { timeout: 5000 })
    if (child.exitCode !== null || child.signalCode !== null) return
    await Promise.all(scriptGroupMembers(stdout, pid).map(async winpid => {
      try { await taskkillTree(winpid) } catch (error) {
        if (processAlive(winpid)) throw error
      }
    }))
  } finally {
    await owned.stop()
  }
}
