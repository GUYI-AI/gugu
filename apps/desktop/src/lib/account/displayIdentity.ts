import { z } from 'zod'
import { rendererLogger } from '../log'

const log = rendererLogger('identity/cell')

const absentIsNull = <T extends z.ZodTypeAny>(field: T) => field.nullable().optional().transform((value): z.infer<T> | null => value ?? null)

/**
 * @@@identity-cell — what is drawn wherever a person or agent appears: name, face, kind, owner, number, removal. The list
 * and roster reads answer it in people[] (absent fields stripped: absent = null); a full read answers it too.
 */
const identitySchema = z.object({
  id: z.string().trim().min(1), type: z.enum(['human', 'agent']), display_name: z.string().trim().min(1),
  avatar: absentIsNull(z.string()), owner_user_id: absentIsNull(z.string()), created_at: absentIsNull(z.string()),
  removed_at: z.string().nullable().optional(), gugu_number: absentIsNull(z.number()),
})
/** @@@profile-cell — everything else about a person, read where a profile is shown. No field in common with the identity. */
const profileSchema = z.object({
  id: z.string().trim().min(1),
  bio: z.string().nullable(), agent_public: z.boolean().nullable(), desired_status: z.enum(['online', 'offline']).nullable(),
  session_archived_at: z.string().nullable().optional(), session_lifecycle_revision: z.number().int().nonnegative().optional(),
  device_id: z.string().nullable(), category: z.string().nullable(), is_official: z.boolean().nullable(), local_path: z.string().nullable(),
  updated_at: z.string().nullable(),
})
export type Identity = z.infer<typeof identitySchema>
export type Profile = z.infer<typeof profileSchema>
/**
 * A person's full row: both cells. `identitiesById` holds identity cells only, so a reader of a profile field takes the
 * profile cell too; the profile half is required here, or an identity cell alone would pass for both and read as null.
 */
export type DisplayIdentity = Identity & Omit<Profile, 'id'>
export const identityFromRow = (value: unknown): Identity => identitySchema.parse(value)
/** The people of an answer. One whose row is malformed is left out, not the whole answer: what names them draws without a name. */
export const peopleFromRows = (rows: readonly unknown[]): Identity[] => rows.flatMap((row) => {
  try { return [identityFromRow(row)] } catch (error) {
    log.error({ userId: (row as { id?: unknown } | null)?.id, error: String(error) }, 'a person could not be read')
    return []
  }
})
export const profileFromRow = (value: unknown): Profile => profileSchema.parse(value)
/** A full read's row: both cells must be in it. */
export const displayIdentityFromRow = (value: unknown): DisplayIdentity => ({ ...profileSchema.parse(value), ...identitySchema.parse(value) })

/** askPeople's number: no other count (a cell table's `send()`) orders people, or a later read reads as older and is dropped. */
export type PeopleAsk = number & { readonly peopleAsk: unique symbol }
let asks = 0
/**
 * @@@people-read-order — taken when a read of people goes out and stored with its answer (imRepository's `putIdentities`):
 * of two answers about a person the one asked for later stays, whichever comes first. Their rows carry nothing that tells.
 */
export const askPeople = (): PeopleAsk => (asks += 1) as PeopleAsk
/** Asks whose read is under way: not yet stored, not yet given up. */
const open = new Set<number>()
const closed = new Set<() => void>()
/** A read of people under one ask, open until it is stored or fails: what events said is kept while an earlier answer can land. */
export async function askingPeople<T>(read: (sent: PeopleAsk) => Promise<T>): Promise<T> {
  const sent = askPeople()
  open.add(sent)
  try { return await read(sent) } finally {
    open.delete(sent)
    for (const listener of closed) listener()
  }
}
/** The oldest ask whose read is under way; Infinity for none. */
export function oldestOpenAsk(): number {
  let oldest = Infinity
  for (const ask of open) if (ask < oldest) oldest = ask
  return oldest
}
/** Hears each ask closing: stored, or given up. */
export function onPeopleAskClosed(listener: () => void): () => void {
  closed.add(listener)
  return () => { closed.delete(listener) }
}
