// The packaged Files App and the MCP host share this formatter. The host supplies the owner's IANA zone.
const ZONED = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const OFFSET = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/
const offsets = new Map()

function offsetName(instant, timeZone) {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const formatter = offsets.get(zone) ?? new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
  offsets.set(zone, formatter)
  return formatter.formatToParts(instant).find((part) => part.type === 'timeZoneName')?.value
}

export function formatMcpTimestamp(value, timeZone) {
  if (typeof value !== 'string') return value
  const parts = ZONED.exec(value)
  if (!parts) return value
  const [, day, clock, fraction, zone] = parts
  // Keep PostgreSQL's source precision instead of rounding its fraction through JS Date.
  const wallTime = `${day}T${clock}`
  const presumedUtc = new Date(`${wallTime}Z`)
  if (!Number.isFinite(presumedUtc.getTime()) || !presumedUtc.toISOString().startsWith(`${wallTime}.`)) return value
  const instant = Date.parse(wallTime + zone)
  if (!Number.isFinite(instant)) return value
  const offset = offsetName(instant, timeZone)
  if (offset === 'GMT') return `${new Date(instant).toISOString().slice(0, -5)}${fraction ?? ''}+00:00`
  const match = OFFSET.exec(offset ?? '')
  if (!match) return value
  const [, sign, hours, minutes, seconds] = match
  const adjustment = (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds ?? 0)) * 1000
  const shifted = new Date(instant + (sign === '-' ? -adjustment : adjustment)).toISOString()
  return `${shifted.slice(0, -5)}${fraction ?? ''}${offset.slice(3)}`
}

/** Project only named, existing fields; no recursion into user data or cursor tokens. */
export function withMcpTimestamps(row, timeZone, ...fields) {
  return { ...row, ...Object.fromEntries(fields.filter((field) => Object.hasOwn(row, field))
    .map((field) => [field, formatMcpTimestamp(row[field], timeZone)])) }
}

// SQLite CURRENT_TIMESTAMP writes UTC without an offset, solely for sessions.created_at.
const SQLITE_UTC = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
export function withMcpSessionTimestamps(row, timeZone) {
  const value = row.created_at
  const created = typeof value === 'string' && SQLITE_UTC.test(value) ? value + 'Z' : value
  return withMcpTimestamps(
    { ...row, ...(created === undefined ? {} : { created_at: created }) },
    timeZone, 'created_at', 'last_active_at',
  )
}
