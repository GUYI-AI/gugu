import { spawn } from '@gugu/core/local/childProcess'
import { buildUserShellBaseEnv } from '@main/utils/childProcessEnv'
import { loginShellEnv } from '@main/utils/userEnv'
import type { RunOutput } from '../password-vault/beta-run'

const RUN_MS = 5 * 60_000
const OUTPUT_BYTES = 4 * 1024 * 1024
/** After bash exits: time for its last output to arrive. */
const DRAIN_MS = 500
const LOCKED = 'the vault was locked, the account changed, its credential was edited or its session is gone.'

/** One approved command in bash, with the person's own shell environment and the released values on top. */
export function runPasswordCommand(command: string, cwd: string, secrets: Record<string, string>, signal: AbortSignal, started: () => void): Promise<RunOutput> {
  if (process.platform === 'win32') return Promise.reject(new Error('password_run is not available on Windows yet.'))
  // Locked while the values were being released: nothing starts.
  if (signal.aborted) return Promise.reject(new Error(`The command was not started: ${LOCKED}`))
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', ['-c', command], { cwd,
      // The base env leaves PATH to its caller; this process's own already holds the login shell's.
      env: { ...buildUserShellBaseEnv({ loginShellEnv: loginShellEnv() }), PATH: process.env.PATH ?? '', ...secrets },
      detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    let size = 0, failure: string | undefined
    const stop = (reason: string) => {
      failure ??= reason
      // Its own process group: what the command started goes with it.
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      if ((size += chunk.length) > OUTPUT_BYTES) return stop('The command printed more than 4 MB; send its output to a file instead.')
      into.push(chunk)
    }
    child.stdout.on('data', take(stdout))
    child.stderr.on('data', take(stderr))
    const timer = setTimeout(() => stop('The command ran longer than 5 minutes and was stopped.'), RUN_MS)
    // The run ends with bash: what it left in its process group holds the values and the pipes, so it goes too. A process
    // that left the group (setsid) is not reached; the spec says so.
    child.on('exit', () => {
      clearTimeout(timer)
      setTimeout(() => {
        try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { /* Nothing left in its group. */ }
        child.stdout.destroy(); child.stderr.destroy()
      }, DRAIN_MS)
    })
    const aborted = () => stop(`The command was stopped: ${LOCKED}`)
    signal.addEventListener('abort', aborted, { once: true })
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', aborted) }
    child.on('spawn', started)
    child.on('error', error => { done(); reject(error) })
    child.on('close', (exitCode, exitSignal) => {
      done()
      if (failure) return reject(new Error(failure))
      resolve({ exitCode, signal: exitSignal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') })
    })
  })
}
