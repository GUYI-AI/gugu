import { z } from 'zod';

/**
 * API 50: a draft into the bound conversation may carry files already in its folder (`attach`), by the path the App holds
 * (`bindings.list`) — never a path of its own.
 */
export type DraftAttachment = { file: string };
export const DRAFT_ATTACHMENTS_MAX = 9;

const attachmentSchema = z.strictObject({ file: z.string().min(1).max(512) });
/** A binding draft's `attach`, checked: at most nine, each a path of the bound folder. */
export function draftAttachmentsOf(value: unknown): DraftAttachment[] {
  const parsed = z.array(attachmentSchema).min(1).max(DRAFT_ATTACHMENTS_MAX).safeParse(value);
  if (!parsed.success) {
    throw Object.assign(new Error(`attach is 1 to ${DRAFT_ATTACHMENTS_MAX} of { file } (a path of the bound conversation's folder, as bindings.list gives it)`), { code: 'invalid' as const });
  }
  return parsed.data;
}
