import { userInfo } from 'node:os';

// Electron's native main and session host are separate bundles in the same process. A failed
// lookup in either one belongs to the same outage until an actual profile lookup succeeds.
const activeProfileOutage = Symbol.for('gugu.windows-profile.active-outage')
const profileOutage = Symbol.for('gugu.windows-profile.error-outage')
type Outlet = 'log' | 'migration-summary'
type Outage = Set<Outlet>
const host = process as NodeJS.Process & { [activeProfileOutage]?: Outage }

export function accountProfileDir(): string {
  try {
    const dir = userInfo().homedir
    delete host[activeProfileOutage]
    return dir
  } catch (cause) {
    const error = new Error('Could not resolve the Windows account profile', { cause })
    return failProfileLookup(error)
  }
}

function failProfileLookup(error: Error): never {
  error.name = 'WindowsProfileUnavailable'
  Object.defineProperty(error, profileOutage, { value: host[activeProfileOutage] ??= new Set<Outlet>() })
  throw error
}

/** Only failures from the OS profile lookup share an episode. Each diagnostic sink gets one. */
export function claimWindowsProfileDiagnostic(error: unknown, outlet: Outlet): boolean {
  if (typeof error !== 'object' || error === null) return true
  const outage = Object.getOwnPropertyDescriptor(error, profileOutage)?.value as Outage | undefined
  if (!outage) return true
  if (outage.has(outlet)) return false
  outage.add(outlet)
  return true
}
