/**
 * The conversation in a record is a tree, and the timeline is the path to its newest line. Every harness writes a
 * rewind the same way in the end: a new line hangs off an older one, and the lines after that older one stay in the
 * file as a branch nobody continues (Claude `/rewind` and revert marks, Qwen and Pi `/rewind`, CodeBuddy's fork notice,
 * a Codex `thread_rolled_back` once its adapter points it at the line before the turns it took back). An adapter only
 * says what each line is (`RecordNode`); which lines the timeline keeps is decided here, the same way for all of them.
 *
 * A fork is a `prompt` or `rewind` node whose parent is not the newest tree line. From the first other child of that
 * parent up to the fork node, every tree line belongs to the abandoned branch. A record has one writer, so the old branch
 * stopped growing at the fork, and the range is exactly that branch. Other lines (tool results beside a parallel call,
 * attachments) never fork, so they stay.
 *
 * A fork is usually seen after the lines it abandons were already handed out. The reader then reads the record again
 * knowing its forks from the decoder's disk index, and this time drops those lines as it meets them. A resume
 * points at that committed index generation and reads only the new suffix.
 */
import { withoutSessionContext } from '../../acp/session-context';
import { RECORDED_PROMPT_DIGEST, sentPromptDigest } from '../../acp/native-prompt';
import type { RecordEntry } from '../contract';

export type RecordNode = {
  id: string;
  /**
   * Null = no parent known: such a line never forks. An adapter whose rewinds can go back to the very start gives the
   * start an id of its own (`RECORD_START`) and hangs its first lines off it.
   */
  parent: string | null;
  /** `prompt` opens a turn, `rewind` only moves the conversation back; either can fork. */
  kind: 'prompt' | 'rewind' | 'line';
};

/** The parent of a conversation's first lines, for adapters that can rewind to before them. */
export const RECORD_START = '#start';

/**
 * A person's prompt starts a turn: its first user message carries the line's id (`RecordEntry.turn`). The session
 * context Gugu sent in front of a prompt is not part of it (`withoutSessionContext`). A prompt the host sent reads back
 * through its receipt as the person sent it (`host-prompts.ts`, by `RECORDED_PROMPT_DIGEST`); taking the context out
 * by its tags here is for what has no receipt: turns from before receipts were kept, imported ones, and other machines'.
 */
export function markTurn(entries: RecordEntry[], node: RecordNode): RecordEntry[] {
  if (node.kind !== 'prompt') return entries;
  entries = entries.flatMap((entry): RecordEntry[] => {
    if (!hasEvent(entry) || entry.event.kind !== 'message' || entry.event.role !== 'user') return [entry];
    const text = withoutSessionContext(entry.event.text);
    if (text === entry.event.text) return [entry];
    // The receipt is of the prompt as sent: the context block, then the person's words (`cell.ts` sends them as blocks).
    // A record may glue the two its own way (Qwen: with a space), so the blocks are rebuilt before the receipt is taken.
    const context = entry.event.text.slice(0, entry.event.text.length - text.length).trimEnd();
    const sent = sentPromptDigest([{ type: 'text', text: context }, ...(text ? [{ type: 'text', text }] : [])]);
    const _meta = { ...entry.event._meta, [RECORDED_PROMPT_DIGEST]: sent };
    return text ? [{ ...entry, event: { ...entry.event, text, _meta } }] : [];
  });
  const first = entries.findIndex((entry) => entry.event?.kind === 'message' && entry.event.role === 'user' && entry.event.steering !== true);
  if (first < 0) return entries;
  const opening = entries[first]!;
  if (!opening.event) return entries;
  return entries.map((entry, index) => index === first ? { ...opening, turn: node.id } : entry);
}

export const hasEvent = (entry: RecordEntry): entry is Extract<RecordEntry, { event: unknown }> => entry.event !== undefined;
