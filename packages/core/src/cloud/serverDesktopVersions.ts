/** Version validation and protocol parsing shared with released peers. No desktop selection or account state is stored. */
export { compareServerVersions } from './serverVersionSelection'
export { VERSION_RETRY_RPC, VERSION_RESTART_RPC } from './serverMachineHealth'

const VERSION_RE = /^[0-9A-Za-z._-]{1,64}$/
const DESKTOP_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/

export function isServerVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION_RE.test(value) && !value.startsWith('.')
}

/** 桌面随 taskhost.open 带来的那一段(形状不对 = null,❌ 带着半截往下走)。 */
type DesktopHello = { id: string; version: string; protocol: number | null }

export function parseDesktopHello(value: unknown): DesktopHello | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !DESKTOP_ID_RE.test(row.id) || !isServerVersion(row.version)) return null
  const protocol = typeof row.protocol === 'number' && Number.isInteger(row.protocol) && row.protocol > 0 ? row.protocol : null
  return { id: row.id, version: row.version, protocol }
}
