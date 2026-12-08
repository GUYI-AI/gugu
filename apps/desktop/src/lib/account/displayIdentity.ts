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
/** A person as a surface draws them: the identity cell, with the profile cell's fields where it is held. */
export type DisplayIdentity = Identity & Partial<Omit<Profile, 'id'>>
export const identityFromRow = (value: unknown): Identity => identitySchema.parse(value)
export const profileFromRow = (value: unknown): Profile => profileSchema.parse(value)
/** A full read's row: both cells must be in it. */
export const displayIdentityFromRow = (value: unknown): Identity & Omit<Profile, 'id'> => ({ ...profileSchema.parse(value), ...identitySchema.parse(value) })
