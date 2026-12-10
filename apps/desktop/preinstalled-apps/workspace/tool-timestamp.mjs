// The Files App program can only import files in its own shipped package. The host's MCP tools use this same formatter.
// Timestamp fields alone call it: an unzoned value, date-only value, or opaque token is not an instant.
const ZONED = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const BEIJING_OFFSET = 8 * 60 * 60 * 1000

export function formatMcpTimestampUtcPlus8(value) {
  if (typeof value !== 'string') return value
  const parts = ZONED.exec(value)
  if (!parts) return value
  const [, day, clock, fraction, zone] = parts
  // Keep the source fraction, including PostgreSQL's microseconds, rather than round through JS Date.
  const wallTime = `${day}T${clock}`
  const presumedUtc = new Date(`${wallTime}Z`)
  if (!Number.isFinite(presumedUtc.getTime()) || !presumedUtc.toISOString().startsWith(`${wallTime}.`)) return value
  const instant = Date.parse(wallTime + zone)
  if (!Number.isFinite(instant)) return value
  const shifted = new Date(instant + BEIJING_OFFSET).toISOString()
  return `${shifted.slice(0, -5)}${fraction ?? ''}+08:00`
}

/** Project only named, existing fields; no recursion into user data or cursor tokens. */
export function withMcpTimestamps(row, ...fields) {
  return { ...row, ...Object.fromEntries(fields.filter((field) => Object.hasOwn(row, field))
    .map((field) => [field, formatMcpTimestampUtcPlus8(row[field])])) }
}


// SQLite CURRENT_TIMESTAMP writes UTC without an offset, solely for sessions.created_at.
// Do not apply that storage convention to arbitrary unzoned input or values from another tool.
const SQLITE_UTC = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
export function withMcpSessionTimestamps(row) {
  const value = row.created_at
  const created = typeof value === 'string' && SQLITE_UTC.test(value) ? value + 'Z' : value
  return withMcpTimestamps(
    { ...row, ...(created === undefined ? {} : { created_at: created }) },
    'created_at', 'last_active_at',
  )
}
