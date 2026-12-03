import { z } from 'zod';

/**
 * A file a person sent with a session turn, as the turn shows it: a file of the agent's DM folder (or of the chat the
 * turn lands in as a card), drawn as a chat draws an attachment.
 */
export const transcriptFileRefSchema = z.object({
  itemId: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** A picture's pixel size, read where it was attached: the transcript draws its box before the bytes arrive. */
  imageDimensions: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
});
export type TranscriptFileRef = z.infer<typeof transcriptFileRefSchema>;

/**
 * A file sent with a session turn: what the turn shows, and `promptText`, what its agent reads of it — the lines a chat
 * attachment is delivered with (`attachmentPromptText`), so an agent cannot tell which door a file came through.
 */
export const turnFileSchema = transcriptFileRefSchema.extend({ promptText: z.string().min(1) });
export type TurnFile = z.infer<typeof turnFileSchema>;
