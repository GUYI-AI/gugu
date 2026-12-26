import type { SyncValue } from './management'
import { payloadSchema } from './schema'

/** One website and account, saved both here and in the cloud before this computer's first merge: one entry where they hold the
 * same, else both are kept (SYNC.md, "First merge"). ❌ compared: entry names, and the ids of fields, made anew at each save. */
export const sameLogin = (a: SyncValue, b: SyncValue) => a.origin === b.origin && a.account === b.account
const holds = (value: SyncValue) => JSON.stringify([value.accountSecret, value.password, value.fields.map(field => JSON.stringify([field.name, field.value, field.secret])).sort()])
const stored = payloadSchema.shape.credentials.element.omit({ id: true, version: true })

/** The cloud's entry with what this one adds: Agents and websites it does not have. Undefined where they do not hold the same,
 * or together are more than an entry may have: ❌ written to the cloud, no computer of the account could read it. */
export function joined(cloud: SyncValue, here: SyncValue): SyncValue | undefined {
  if (holds(cloud) !== holds(here)) return undefined
  const both = { ...cloud, grants: [...cloud.grants, ...here.grants.filter(grant => !cloud.grants.some(old => old.subject === grant.subject))], sites: [...new Set([...cloud.sites, ...here.sites])] }
  return stored.safeParse(both).success ? both : undefined
}

const MAX_NAME = 200
/** As the list shows it. */
export const shownName = (value: SyncValue) => value.name || new URL(value.origin).hostname
/** No longer than `max` as the schema counts, never cut inside a character. */
function cut(text: string, max: number): string {
  let kept = ''
  for (const { segment } of new Intl.Segmenter().segment(text)) { if (kept.length + segment.length > max) break; kept += segment }
  return kept
}
/** `name` with what `from` adds: the computer it comes from, numbered from the second on. ❌ shortened: the addition. */
export function nameFrom(name: string, computer: string, from: (computer: string, count: number) => string, taken: ReadonlySet<string>): string {
  for (let count = 1; ; count++) {
    const end = from(cut(computer, MAX_NAME / 2), count), next = cut(name, MAX_NAME - end.length) + end
    if (!taken.has(next)) return next
  }
}
