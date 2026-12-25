import type { DeviceKind } from '@gugu/core'

/**
 * @@@device-kind - What device this process is, as its entry declared it (core takes it as a parameter and never infers
 * it). Every entry declares it before anything here runs: the desktop window (window-entry.ts) and the web build's host
 * (session-host-entry.ts) as `desktop`; the server entry for every command, `desktop` for the desktop's account process
 * and `server` for all others (server-entry.ts `runCommand`). An undeclared process is a bug and fails.
 */
export function deviceKind(env: NodeJS.ProcessEnv = process.env): DeviceKind {
  const declared = env.GUGU_DEVICE_KIND
  if (declared === 'server' || declared === 'desktop') return declared
  throw new Error(declared === undefined
    ? 'This process\'s entry did not declare its device kind (GUGU_DEVICE_KIND)'
    : `GUGU_DEVICE_KIND is ${declared}: neither server nor desktop`)
}

/**
 * The desktop's account process (accounts in their own processes): this computer's device, in a process with no window
 * (GUGU_SERVER_MODE). What only a window or the OS desktop can do there is asked of the window (server/window-calls.ts).
 */
export function isDesktopAccountProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUGU_SERVER_MODE === '1' && deviceKind(env) === 'desktop'
}
