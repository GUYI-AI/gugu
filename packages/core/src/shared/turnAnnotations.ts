import { z } from 'zod';

/** Visible source excerpts are plain text. Full source/UI metadata is not part of the visible record. */
export const ANNOTATION_EXCERPT_CHARS = 360;
const excerpt = z.string().min(1).max(2 * ANNOTATION_EXCERPT_CHARS + 1);
const sourceId = z.string().min(1).max(512);
const annotationSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chat'), chatId: sourceId, messageId: sourceId, excerpt }),
  z.object({ kind: z.literal('session'), sessionId: sourceId, itemId: sourceId, excerpt }),
  z.object({ kind: z.literal('file'), excerpt: excerpt.optional() }),
  z.object({ kind: z.literal('web'), excerpt: excerpt.optional() }),
  z.object({ kind: z.literal('diff'), excerpt: excerpt.optional() }),
]);
export type AnnotationSource = z.infer<typeof annotationSourceSchema>;
/**
 * One comment a person left on something they were looking at (a page, an HTML file, a diff line), sent beside their
 * words. The person sees the original selection and the comment; older records only have the target label.
 *
 * This text is the sender's own: written by the composer from the person's comment and what they selected, with nothing
 * of the host in it. It stays with the message, never drawn, so a resend of the message carries it again.
 */
export const turnAnnotationSchema = z.object({
  number: z.number().int().min(1),
  /** What the comment points at, as the composer showed it: a file path, a page address, a diff file. */
  target: z.string().min(1),
  comment: z.string(),
  promptText: z.string().min(1),
  // An unreadable optional enhancement must never make the author's comment or message unreadable.
  source: annotationSourceSchema.optional().catch(undefined),
});
export type TurnAnnotation = z.infer<typeof turnAnnotationSchema>;

/** What a card names: the last part of the target (a file name, a page's last path segment); the whole target is its hover. */
export function annotationTargetName(target: string): string {
  const path = target.replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1) || target;
}

/** The message text as read by people, including standalone comments. */
export function annotatedMessageText(words: string, annotations: readonly TurnAnnotation[] | null | undefined): string {
  if (!annotations?.length) return words;
  return [words, ...annotations.map(a => [a.target, a.comment].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
}

/** The agent's one text block for a message's annotations, ahead of the person's own words. */
export function annotationPromptText(annotations: readonly TurnAnnotation[] | undefined): string | null {
  return annotations?.length ? annotations.map(annotation => annotation.promptText).join('\n\n') : null;
}
