import { sha256 } from '@noble/hashes/sha2.js';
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

/** chat.messages.annotations holds at most this many bytes as PostgreSQL writes it out (messages_annotations_shape). */
export const MESSAGE_ANNOTATIONS_MAX_BYTES = 64 * 1024;

/** Bytes as PostgreSQL JSONB text writes the value: JSON with one space after every colon and every comma. */
export function annotationsStoredBytes(value: unknown): number {
  let spaces = 0;
  const json = JSON.stringify(value, (_, field: unknown) => {
    if (field && typeof field === 'object') {
      const fields = Object.keys(field).length;
      spaces += Math.max(0, fields - 1) + (Array.isArray(field) ? 0 : fields);
    }
    return field;
  });
  return new TextEncoder().encode(json).length + spaces;
}

/** Whether one comment fits a message on its own. */
export function annotationFitsMessage(row: TurnAnnotation): boolean {
  return annotationsStoredBytes([row]) <= MESSAGE_ANNOTATIONS_MAX_BYTES;
}

/**
 * A send's comments as the messages that carry them, in order: each list fits one message. A list that fits is one
 * message; a longer review goes on in the next ones, none dropped or changed. Every comment must fit a message on its
 * own (annotationFitsMessage); the sender checks that before it sends.
 */
export function messageAnnotationBatches(rows: readonly TurnAnnotation[]): TurnAnnotation[][] {
  const batches: TurnAnnotation[][] = [];
  let bytes = 0;
  for (const row of rows) {
    if (!annotationFitsMessage(row)) throw new Error(`comment ${row.number} is larger than a message can hold`);
    // `[row]` is the row and its brackets; a row after another adds it and ", ".
    const size = annotationsStoredBytes([row]) - 2;
    const last = batches.at(-1);
    if (last && bytes + 2 + size <= MESSAGE_ANNOTATIONS_MAX_BYTES) {
      last.push(row);
      bytes += 2 + size;
    } else {
      batches.push([row]);
      bytes = 2 + size;
    }
  }
  return batches;
}

/**
 * The id of the `index`th message (1-based) that goes on with a message's comments: derived from the message's own id,
 * so a send replayed after a lost answer or a restart writes the same messages again, never new ones. SHA-256 of the
 * pair, written as a UUID (version 8).
 */
export function followingMessageId(messageId: string, index: number): string {
  const hex = [...sha256(new TextEncoder().encode(`${messageId}#comments-${index}`)).slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0'))
  hex[6] = `8${hex[6]![1]}`;
  hex[8] = (0x80 | (parseInt(hex[8]!, 16) & 0x3f)).toString(16);
  const id = hex.join('');
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20, 32)}`;
}
