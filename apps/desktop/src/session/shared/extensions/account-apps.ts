import { z } from 'zod'
import { compareExtensionVersions } from './manifest'

/**
 * The person's Apps as their account keeps them (`identity.user_settings`, scope `apps`): one record per App identity
 * (`<publisher>/<id>`). A computer of theirs installs one only when it is needed there; the computers that have it keep
 * it set the same way and allowed the same things. A record holds what the person decided and where the bytes came
 * from — never code, commands or secrets.
 *
 * Each computer keeps what it last took from the account (the base) beside its Apps, and merges three ways: what only
 * this computer changed goes to the account, what only the account changed is applied here. No clock is compared.
 */

const codeSchema = z.object({
  origin: z.enum(['preinstalled', 'market', 'attachment', 'folder', 'fork']),
  version: z.string(),
  /** Of manifest.json: a computer installs only the manifest the person agreed to. */
  digest: z.string(),
  publisher: z.object({ id: z.string(), name: z.string().optional() }).optional(),
  /** What a computer without it shows. */
  name: z.string().optional(),
  subtitle: z.string().optional(),
  /** A computer of theirs that has these bytes: asked for them when the market does not serve them. */
  device: z.string().optional(),
})

export type AppCode = z.infer<typeof codeSchema>

const stateSchema = z.object({
  code: codeSchema,
  /** Declared permissions the person agreed to, and the ones they took back. */
  permissions: z.object({ capabilities: z.array(z.string()), network: z.array(z.string()) }),
  revoked: z.array(z.string()),
  enabled: z.boolean(),
  autoUpdate: z.boolean(),
  toolsListed: z.boolean(),
  /** D-30: given to every agent of theirs, on every computer (a chat's grant is already the account's own row). */
  everyAgent: z.boolean(),
  settings: z.record(z.string(), z.union([z.string(), z.boolean()])),
  credentials: z.record(z.string(), z.string()),
  scripts: z.array(z.string()),
})

export type AppState = z.infer<typeof stateSchema>

/** `wanted`: computers (device ids) the person needs it on that do not have it yet. */
const entrySchema = stateSchema.extend({ wanted: z.array(z.string()).optional() })
export type AppEntry = z.infer<typeof entrySchema>

export const appRecordSchema = z.union([z.object({ removed: z.literal(true) }), entrySchema])
export type AppRecord = z.infer<typeof appRecordSchema>

/** What this computer last took from the account, field by field: a field not applied here yet is left out, and retried. */
export type AppBase = { removed: true } | Partial<AppState>

/** `rows` saying computer `deviceId` needs App `key`; unchanged for one the account does not have. */
export function withWanted(rows: Record<string, unknown>, key: string, deviceId: string): Record<string, unknown> {
  const record = appRecordSchema.safeParse(rows[key])
  if (!record.success || isRemoved(record.data) || record.data.wanted?.includes(deviceId)) return rows
  return { ...rows, [key]: { ...record.data, wanted: [...(record.data.wanted ?? []), deviceId] } }
}

/** Whether what the person agreed to covers all a manifest declares. */
export const agreedTo = (agreed: AppState['permissions'], declared: { capabilities?: readonly string[]; network?: readonly string[] } | undefined): boolean =>
  (declared?.capabilities ?? []).every((word) => agreed.capabilities.includes(word))
  && (declared?.network ?? []).every((host) => agreed.network.includes(host))

export const isRemoved = (record: AppRecord | AppBase | undefined): record is { removed: true } =>
  !!record && 'removed' in record

const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)

/** The same bytes: which computer holds them, and what a publisher is called, say nothing. */
const sameField = (key: keyof AppState, a: unknown, b: unknown): boolean => {
  if (key !== 'code' || !a || !b) return same(a, b)
  const bytes = ({ origin, version, digest, publisher }: AppCode) => ({ origin, version, digest, publisher: publisher?.id })
  return same(bytes(a as AppCode), bytes(b as AppCode))
}

const FIELDS = Object.keys(stateSchema.shape) as (keyof AppState)[]

/** Order of keys and of set-like lists says nothing. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])].sort()

/** Both sides' additions and removals since the base, so two computers taking different things back keep both. */
function mergeSet(base: readonly string[] | undefined, local: readonly string[], remote: readonly string[]): string[] {
  if (!base) return union(local, remote)
  const removed = new Set(base.filter((word) => !local.includes(word)))
  return union(remote.filter((word) => !removed.has(word)), local.filter((word) => !base.includes(word)))
}

/**
 * Where both sides differ from the base, or there is no base: the newer version of the App; for the rest the account's
 * value, except that taking something away stands (switched off, not given to agents, permissions agreed to on either
 * side kept as agreed).
 */
function mergeField<K extends keyof AppState>(key: K, base: AppState[K] | undefined, local: AppState[K], remote: AppState[K]): AppState[K] {
  if (sameField(key, local, remote)) return remote
  if (key === 'revoked' || key === 'scripts') {
    return mergeSet(base as string[] | undefined, local as string[], remote as string[]) as AppState[K]
  }
  if (base !== undefined && sameField(key, local, base)) return remote
  if (base !== undefined && sameField(key, remote, base)) return local
  if (key === 'code') return compareExtensionVersions((local as AppCode).version, (remote as AppCode).version) > 0 ? local : remote
  if (key === 'enabled' || key === 'everyAgent') return false as AppState[K]
  if (key === 'permissions') {
    const [a, b] = [local as AppState['permissions'], remote as AppState['permissions']]
    return { capabilities: union(a.capabilities, b.capabilities), network: union(a.network, b.network) } as AppState[K]
  }
  return remote
}

export type AppStep =
  /** Nothing to do on this computer; `record` differs from the account's when it should be written there. */
  | { kind: 'keep'; record: AppRecord | undefined }
  | { kind: 'uninstall'; record: AppRecord }
  | { kind: 'install'; record: AppEntry }
  /** Installed here: bring it to `record` (the fields that differ from `local`). */
  | { kind: 'update'; record: AppEntry }

/**
 * One App: what the account says (`remote`), what is installed here (`local`), what this computer last took (`base`).
 * `local` undefined is an App known not to be here: never put in, or uninstalled (one that only cannot be read is not asked about).
 * `wanted`: the person needs it on this computer — the only way the account puts an App on one. `uninstalled`: they took it
 * off here and the account was not told yet.
 * Uninstalling anywhere removes it everywhere, and every computer waiting for it stops waiting; installing it again after
 * that brings it back.
 */
export function reconcileApp(
  remote: AppRecord | undefined,
  local: AppState | undefined,
  base: AppBase | undefined,
  here: { wanted?: boolean; uninstalled?: boolean } = {},
): AppStep {
  if (!local) {
    if (!remote || isRemoved(remote)) return { kind: 'keep', record: remote }
    // Had it and the person uninstalled it here: whatever still waits for it goes with the record.
    if (here.uninstalled || (base && !isRemoved(base))) return { kind: 'keep', record: { removed: true } }
    return here.wanted ? { kind: 'install', record: remote } : { kind: 'keep', record: remote }
  }
  if (!remote) return { kind: 'keep', record: local }
  if (isRemoved(remote)) {
    // Installed again here after this computer had taken the removal.
    if (isRemoved(base)) return { kind: 'keep', record: local }
    return { kind: 'uninstall', record: remote }
  }
  const taken = base && !isRemoved(base) ? base : {}
  const merged = Object.fromEntries(FIELDS.map((key) => [key, mergeField(key, taken[key], local[key], remote[key])])) as AppEntry
  if (remote.wanted) merged.wanted = remote.wanted
  return FIELDS.every((key) => sameField(key, merged[key], local[key])) ? { kind: 'keep', record: merged } : { kind: 'update', record: merged }
}

export const sameRecord = (a: AppRecord | undefined, b: AppRecord | undefined): boolean => same(a, b)

/**
 * The base after a pass: what of `record` this computer now has. `local` is read again after applying; a field that
 * still differs stays as it was, so the next pass applies it again instead of taking it for the person's own change.
 */
export function baseAfter(record: AppRecord | undefined, local: AppState | undefined, base: AppBase | undefined): AppBase | undefined {
  if (!record) return undefined
  if (isRemoved(record)) return local ? base : record
  if (!local) return base
  const taken = base && !isRemoved(base) ? base : {}
  return Object.fromEntries(FIELDS.flatMap((key) => {
    const value = sameField(key, local[key], record[key]) ? record[key] : taken[key]
    return value === undefined ? [] : [[key, value]]
  })) as AppBase
}
