import type { ExecResult } from './types'
// `.ts` paths: the run-program worker is started by node as it is in tests.
import { spawnOwnedChild } from './owned-child.ts'

const PROCESS_GROUP_KILL_GRACE_MS = 100
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024
/** A program that has ended is given this long after its last output: what it wrote is read within milliseconds. */
const OUTPUT_QUIET_MS = 1_000

type ProcessGroupExecOptions = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeout?: number
  maxBuffer?: number
  signal?: AbortSignal
  onSpawn?: (pid: number) => void
  onStderr?: (chunk: string) => void
}

/**
 * Buffer a child command while owning a dedicated process group. This is used by
 * one-shot probes whose wrappers may fork descendants that must die with the probe.
 * Cancelled, out of time or too much output: it settles once that whole tree has stopped.
 *
 * @@@output-after-exit - `close` comes only when nobody holds the program's output pipes any more, and somebody else can:
 * a process it left behind, and on Windows any program another thread starts at the same moment (libuv before the
 * PROC_THREAD_ATTRIBUTE_HANDLE_LIST change lets a new process inherit every inheritable handle). If that one stays, `close`
 * never comes. So a program that has ended also counts as finished once its output has been quiet for a second.
 */
export function execInProcessGroup(
  command: string,
  args: string[],
  options: ProcessGroupExecOptions
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const owned = spawnOwnedChild(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      onError: (error) => {
        // `code` 在这条路上是退出码(调用方据它判「跑没跑起来」),系统错误名挪到 `spawnErrorCode`,❌ 丢掉。
        const spawnErrorCode = (error as NodeJS.ErrnoException).code ?? null
        settle(() => reject(Object.assign(error, { ...output(), code: null, spawnErrorCode })))
      }
    })
    const child = owned.child
    const stdout: string[] = []
    const stderr: string[] = []
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER
    const pgid = child.pid
    if (pgid) options.onSpawn?.(pgid)
    let settled = false
    let stopping = false
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
    let limit: ReturnType<typeof setTimeout> | undefined
    let quiet: ReturnType<typeof setTimeout> | undefined

    const output = () => ({ stdout: stdout.join(''), stderr: stderr.join('') })
    const residualCount = (): number | undefined => {
      if (!pgid || process.platform === 'win32') return undefined
      try {
        process.kill(-pgid, 0)
        return 1
      } catch {
        return 0
      }
    }
    const settle = (answer: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(limit)
      clearTimeout(quiet)
      options.signal?.removeEventListener('abort', onAbort)
      // Whoever still holds them must not keep this thread waiting.
      child.stdout?.destroy()
      child.stderr?.destroy()
      answer()
    }
    /** Stop the whole tree, then fail with `reason`; a tree that cannot be stopped is the more important failure. */
    const stopWith = (reason: () => unknown): void => {
      if (stopping) return
      stopping = true
      owned.stop({ graceMs: PROCESS_GROUP_KILL_GRACE_MS }).then(
        () => settle(() => reject(reason())),
        (error: unknown) => settle(() => reject(error))
      )
    }
    const onAbort = (): void => stopWith(() => options.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    const finish = (): void => {
      if (!exit || stopping) return
      const { code, signal } = exit
      const processGroupResidualCount = residualCount()
      if (code === 0 && processGroupResidualCount) void owned.stop({ graceMs: PROCESS_GROUP_KILL_GRACE_MS }).catch(() => {})
      settle(() => code === 0
        ? resolve({ ...output(), processGroupResidualCount })
        : reject(Object.assign(new Error(output().stderr || `Process exited with ${code ?? signal ?? 'unknown'}`), { ...output(), code, signal })))
    }
    const waitForQuiet = (): void => {
      clearTimeout(quiet)
      quiet = setTimeout(finish, OUTPUT_QUIET_MS)
    }

    const collect = (chunks: string[], seen?: (chunk: string) => void) => {
      let bytes = 0
      return (chunk: string): void => {
        chunks.push(chunk)
        seen?.(chunk)
        if (exit) waitForQuiet()
        bytes += Buffer.byteLength(chunk)
        if (bytes > maxBuffer) stopWith(() => Object.assign(new Error('stdout/stderr exceeded maxBuffer'), {
          ...output(), code: null, processGroupResidualCount: residualCount()
        }))
      }
    }
    child.stdout?.setEncoding('utf8').on('data', collect(stdout))
    child.stderr?.setEncoding('utf8').on('data', collect(stderr, options.onStderr))
    child.on('exit', (code, signal) => {
      exit = { code, signal }
      waitForQuiet()
    })
    child.on('close', finish)
    if (options.timeout) {
      limit = setTimeout(() => {
        // It ended in time: only what it left behind is still writing.
        if (exit) return finish()
        stopWith(() => Object.assign(new Error(`Timed out after ${options.timeout}ms`), {
          ...output(), code: null, killed: true, timedOut: true, processGroupResidualCount: residualCount()
        }))
      }, options.timeout)
    }
    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export type { ProcessGroupExecOptions }
