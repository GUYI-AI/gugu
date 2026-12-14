import { userInfo } from 'node:os';

// Electron's native main and session host are separate bundles in the same process. A failed
// lookup in either one belongs to the same outage until an actual profile lookup succeeds.
const activeProfileOutage = Symbol.for('gugu.windows-profile.active-outage')
const profileOutage = Symbol.for('gugu.windows-profile.error-outage')
type Outage = { reported?: boolean }
const host = process as NodeJS.Process & { [activeProfileOutage]?: Outage }

export function accountProfileDir(): string {
  try {
    const dir = userInfo().homedir
    delete host[activeProfileOutage]
    return dir
  } catch (cause) {
    const error = new Error('Could not resolve the Windows account profile', { cause })
    Object.assign(error, localOsErrorFields(cause), { name: 'WindowsProfileUnavailable' })
    Object.defineProperty(error, profileOutage, { value: host[activeProfileOutage] ??= {} })
    throw error
  }
}

/** Only the migration summary coalesces errors from the same OS profile lookup failure. */
export function claimWindowsProfileSummary(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return true
  const outage = Object.getOwnPropertyDescriptor(error, profileOutage)?.value as Outage | undefined
  if (!outage) return true
  if (outage.reported) return false
  outage.reported = true
  return true
}

/** Keep the OS diagnostics, whose message and path may name a private directory. */
export function localOsErrorFields(error: unknown): { code: string | null; syscall: string | null } {
  const { code, syscall } = (error ?? {}) as NodeJS.ErrnoException
  return { code: typeof code === 'string' ? code : null, syscall: typeof syscall === 'string' ? syscall : null }
}
