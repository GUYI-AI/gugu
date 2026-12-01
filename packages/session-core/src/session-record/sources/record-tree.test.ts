import { describe, expect, it } from 'vitest';
import { nativePromptMeta, recordedPromptDigest } from '../../acp/native-prompt';
import { HOST_PROMPT_HASH } from '../../acp/native-prompt-key';
import type { RecordEntry } from '../contract';
import { markTurn, type RecordNode } from './record-tree';

// What the host sends with a harness's first prompt when the harness has no system slot: the session context as a
// block of its own, then the person's words (`cell.ts`, `contextBlocks`). Its receipt is taken over those blocks.
const context = '<gugu_platform>\nYou are participating in Gugu.\n</gugu_platform>\n<agent_identity reason="new_acp_session">\nparticipant_id: user:1\n</agent_identity>';
const words = 'Reply with exactly: ALPHA';
const sent = nativePromptMeta([{ type: 'text', text: context }, { type: 'text', text: words }])[HOST_PROMPT_HASH];

const node: RecordNode = { id: 'n1', parent: null, kind: 'prompt' };
const opening = (text: string): RecordEntry[] => [{ key: 'k1', event: { kind: 'message', role: 'user', messageId: 'm1', text } }];
const marked = (text: string) => {
  const [entry] = markTurn(opening(text), node);
  if (entry?.event?.kind !== 'message') throw new Error('no message');
  return { text: entry.event.text, _meta: entry.event._meta ?? undefined };
};

describe('markTurn: the first prompt, with the session context in front of it', () => {
  it('gives the receipt the host took, however the record glued the context to the words', () => {
    // Qwen keeps both blocks as one text joined by a space; CodeBuddy and the host join them by line.
    for (const glued of [`${context} ${words}`, `${context}\n${words}`]) {
      const event = marked(glued);
      expect(event.text).toBe(words);
      expect(recordedPromptDigest(event)).toBe(sent);
    }
  });

  it('leaves a prompt without context to its own text', () => {
    const event = marked(words);
    expect(event.text).toBe(words);
    expect(recordedPromptDigest(event)).toBe(nativePromptMeta([{ type: 'text', text: words }])[HOST_PROMPT_HASH]);
  });
});
