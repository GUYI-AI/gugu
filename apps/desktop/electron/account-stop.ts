/**
 * @@@account-stop - How an account process stops when something inside it asks: the same stop its SIGTERM handler runs
 * (main.ts hands it in from signal-exit.ts). Never `process.kill(process.pid, …)`: on Windows that is TerminateProcess
 * with exit code 1, so no handler runs, nothing is flushed or closed, and the exit code differs from Mac and Linux.
 * A stop asked for before main has loaded (the window closed the control channel during the sign-in) runs once it has.
 */
let stop: (() => void) | null = null
let asked = false

export function provideAccountStop(fn: () => void): void {
  if (stop) throw new Error('The account stop is already provided')
  stop = fn
  if (asked) fn()
}

export function stopAccountProcess(): void {
  if (stop) stop()
  else asked = true
}
