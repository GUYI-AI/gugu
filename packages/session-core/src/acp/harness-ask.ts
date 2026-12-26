import { z } from 'zod';

/**
 * A question a harness put to the person and did not wait for: its tool returned at once, so the answer goes back as the
 * person's next input. Codex's `request_user_input_async`, and its `request_user_input` when it says it is not blocking.
 * (A question the harness does wait on is a permission request instead: it is answered into that call.)
 */
export const harnessAskSchema = z.object({
  /** The harness's own id of this ask: seen twice, it is still one card. */
  key: z.string().min(1),
  questions: z.array(z.object({
    question: z.string().min(1),
    header: z.string().optional(),
    options: z.array(z.object({ label: z.string().min(1), description: z.string().optional() })),
  })).min(1),
  /** How the harness reads an answer (`questionReplyText`). Absent: in Gugu's own wording. */
  reply: z.object({ tag: z.string().min(1), questionIds: z.array(z.string().min(1)) }).optional(),
});
export type HarnessAsk = z.infer<typeof harnessAskSchema>;
