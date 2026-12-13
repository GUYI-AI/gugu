/**
 * API 82 `gugu.runScript`: one script the person approved, fed to `bash -s` on this computer or over the SSH path it has
 * to another machine. The script never says where it runs. Neither its text nor its output is logged.
 */
import { spawn } from '@gugu/core/local/childProcess'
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
  // This computer's bash on Windows would be WSL's, another system: a Windows computer runs no script.
  if (!target && process.platform === 'win32') return Promise.reject(refuse('unavailable', 'Running a script on a Windows computer is not supported'))
  return new Promise((resolve, reject) => {
    const [command, args] = target ? ['ssh', sshBatchArgs(target, 'bash -s', null)] as const : ['bash', ['-s']] as const
    // Its own process group here: stopping it stops what it started on this computer. Over SSH only the connection is cut.
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    const run: AppScriptRun = { code: null, stdout: '', stderr: '', ended: 'exit' }
    const stop = (ended: AppScriptRun['ended']) => {
      if (run.ended !== 'exit') return
      run.ended = ended
      // No group once the script itself exited (and none on Windows); what it left may still hold the pipes.
      try { process.kill(-child.pid!, 'SIGKILL') } catch { child.kill('SIGKILL') }
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    for (const name of ['stdout', 'stderr'] as const) {
      child[name].setEncoding('utf8').on('data', (chunk: string) => {
        run[name] += chunk
        if (run.stdout.length + run.stderr.length > SCRIPT_OUTPUT_MAX) stop('too-much-output')
      })
    }
    child.stdin.on('error', () => undefined)
    child.on('error', (error) => reject(refuse('unavailable', error.message)))
    child.on('close', (code) => resolve({ ...run, code }))
    child.on('close', () => clearTimeout(timer)).on('error', () => clearTimeout(timer))
    child.stdin.end(script)
  })
}
