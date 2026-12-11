import { z } from 'zod'

const absentIsNull = <T extends z.ZodTypeAny>(field: T) => field.nullable().optional().transform((value): z.infer<T> | null => value ?? null)

/**
 * @@@identity-cell - what is drawn wherever a person or agent appears. The list, roster and conversation reads answer it
 * in `people` (the server leaves null fields out); a full read answers it too.
 */
const identitySchema = z.object({
  id: z.string().trim().min(1), type: z.enum(['human', 'agent']), display_name: z.string().trim().min(1),
  avatar: absentIsNull(z.string()), owner_user_id: absentIsNull(z.string()), created_at: absentIsNull(z.string()),
  removed_at: z.string().nullable().optional(), gugu_number: absentIsNull(z.number()),
})
/** A person's full row: the identity and what only a profile shows. */
const displayIdentitySchema = identitySchema.extend({
  bio: z.string().nullable(), agent_public: z.boolean().nullable(), desired_status: z.enum(['online', 'offline']).nullable(),
  session_archived_at: z.string().nullable().optional(), session_lifecycle_revision: z.number().int().nonnegative().optional(),
  device_id: z.string().nullable(), category: z.string().nullable(), is_official: z.boolean().nullable(), local_path: z.string().nullable(), updated_at: z.string().nullable(),
})
export type Identity = z.infer<typeof identitySchema>
export type DisplayIdentity = z.infer<typeof displayIdentitySchema>
export const identityFromRow = (value: unknown): Identity => identitySchema.parse(value)
export const displayIdentityFromRow = (value: unknown): DisplayIdentity => displayIdentitySchema.parse(value)
