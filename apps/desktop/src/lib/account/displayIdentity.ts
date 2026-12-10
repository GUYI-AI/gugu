import { z } from 'zod'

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
export const profileFromRow = (value: unknown): Profile => profileSchema.parse(value)
/** A full read's row: both cells must be in it. */
export const displayIdentityFromRow = (value: unknown): DisplayIdentity => ({ ...profileSchema.parse(value), ...identitySchema.parse(value) })

type PersonCells = { identity?: Identity; profile?: Profile }

/**
 * @@@people-read-order — what a read of a person may write: each cell only over the one held when the read went out
 * (`before`). A cell somebody stored since (I saved my agent, another read answered first) stays, and the two cells are
 * judged apart: this answer may be older, and its versions cannot tell.
 */
export function cellsToWrite(read: PersonCells & { identity: Identity }, before: PersonCells, now: PersonCells): Identity | DisplayIdentity {
  const identity = now.identity && now.identity !== before.identity ? now.identity : read.identity
  return read.profile && now.profile === before.profile ? { ...read.profile, ...identity } : identity
}
