import { foldEntityContent, messageContentText, onlyText, patchEntityMeta } from '../models/entity-content';
import type { TranscriptMessage, TranscriptThinking } from '../models/turns';
import type { NormalizedEvent } from './normalized-event';

/** One content fold owns both canonical blocks and their text projection; a reply's or thought's text-only blocks are
 *  not kept beside it (@@@text-sent-once). A person's message keeps them: they are what was sent. */
export function foldMessageContent<T extends TranscriptMessage | TranscriptThinking>(
  item: T,
  event: Extract<NormalizedEvent, { kind: 'message' | 'thinking' }>,
): T {
  const previous = item.content ?? (item.text ? [{ type: 'text', text: item.text }] : []);
  const incoming = event.contentMode === 'replace' ? event.content : event.content ?? [{ type: 'text', text: event.text }];
  const content = foldEntityContent(previous, incoming, event.contentMode ?? 'append');
  const { content: _prior, ...rest } = item;
  const echo = (item.kind === 'thinking' || item.role === 'assistant') && onlyText(content);
  const next = { ...rest, ...(echo ? {} : { content }), text: messageContentText(content) } as T;
  const meta = patchEntityMeta(item._meta, event._meta);
  if (meta === undefined) delete next._meta;
  else next._meta = meta;
  return next;
}
