import { z } from 'zod';

/** A version in the task agent's DM folder. Local placement hints never belong in an Agent card. */
export const turnFileRefSchema = z.object({
  itemId: z.string().min(1),
  version: z.number().int().min(1),
  name: z.string().min(1),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** A picture's pixel size, read where it was attached: the transcript draws its box before the bytes arrive. */
  imageDimensions: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
  path: z.string().optional(),
  workspacePath: z.string().startsWith('.gugu/attachments/').optional(),
  /** Host-pinned first-input placement. A failed read must stop dispatch, rather than sending only its caption. */
  requiredPlacement: z.object({ chatId: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
});
export type TurnFileRef = z.infer<typeof turnFileRefSchema>;
/** Human-visible/replay metadata: model context and host paths stay out of the transcript. */
export const transcriptFileRefSchema = turnFileRefSchema.omit({ path: true, workspacePath: true, requiredPlacement: true });
export type TranscriptFileRef = z.infer<typeof transcriptFileRefSchema>;
export const promptFileSchema = turnFileRefSchema.extend({ promptText: z.string().optional() });
