import type { DeviceKind } from '@gugu/core'

/**
 * @@@device-kind - What device this process is, as its entry declared it (core takes it as a parameter and never infers
 * it). The server entry declares it for every account it runs, before the main process loads: `server` for a deployed
 * server, `desktop` for the desktop's account process (server-entry.ts `runAccount`). The desktop window has no such
 * entry and is the desktop; a server process that reaches here undeclared is a bug, and fails.
 */
export function deviceKind(env: NodeJS.ProcessEnv = process.env): DeviceKind {
  const declared = env.GUGU_DEVICE_KIND
  if (declared === 'server' || declared === 'desktop') return declared
  if (declared !== undefined) throw new Error(`GUGU_DEVICE_KIND is ${declared}: neither server nor desktop`)
  if (env.GUGU_SERVER_MODE === '1') throw new Error('The server entry did not declare this process\'s device kind (GUGU_DEVICE_KIND)')
  return 'desktop'
}
