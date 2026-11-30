import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { HOST_PROMPT_HASH } from '../acp/native-prompt-key';
import type { PromptTurn } from '../acp/native-prompt';
import { HostPrompts } from './host-prompts';

// @@@turn-identity: a record's copy of a turn takes the name the runtime gave it, from the receipt of its opening prompt.
const digest = (c: string) => c.repeat(64);
const prompt = (turnId: string, native: string, receipt: string) => ({ kind: 'message' as const, id: `${turnId}:message:${native}`, seq: 0,
  role: 'user' as const, text: 'words', _meta: { [HOST_PROMPT_HASH]: receipt } });
const reply = (turnId: string, native: string) => ({ kind: 'message' as const, id: `${turnId}:message:${native}`, seq: 1, role: 'assistant' as const, text: 'reply' });
const tool = (turnId: string, call: string) => ({ kind: 'tool' as const, id: `${turnId}:tool:${call}`, seq: 2, toolCallId: call, title: 'Read', status: 'completed' as const });
const recordTurn = (id: string, items: readonly unknown[]): TranscriptTurn => ({ id, seq: 0, initiator: 'user', outcome: { kind: 'done' }, items } as TranscriptTurn);
const link = (turn: string, opened = true): PromptTurn => ({ turn, referenceId: turn.slice('S:'.length), opened });
const receipts = (byReceipt: Record<string, PromptTurn[]>, byNative: Record<string, PromptTurn> = {}) =>
  ({ byReceipt: (d: string) => byReceipt[d] ?? [], byNativeId: (n: string) => byNative[n] });

describe('a record turn takes the name the runtime gave it', () => {
  it('by the id the agent gave its opening prompt, renaming every id it prefixed', () => {
    const named = new HostPrompts(undefined, receipts({}, { 'uuid-1': link('S:source:a') }))
      .restore([recordTurn('S:rec-1', [prompt('S:rec-1', 'uuid-1', digest('a')), reply('S:rec-1', 'msg-1'), tool('S:rec-1', 'call-1')])]);
    expect(named.map(turn => turn.id)).toEqual(['S:source:a']);
    expect(named[0]!.referenceId).toBe('source:a');
    expect(named[0]!.items.map(item => item.id)).toEqual(['S:source:a:message:uuid-1', 'S:source:a:message:msg-1', 'S:source:a:tool:call-1']);
  });
  it('by the receipt of its opening prompt when exactly one turn was opened with those words', () => {
    const prompts = new HostPrompts(undefined, receipts({ [digest('b')]: [link('S:source:b')] }));
    expect(prompts.restore([recordTurn('S:rec-2', [prompt('S:rec-2', 'r2', digest('b'))])]).map(turn => turn.id)).toEqual(['S:source:b']);
  });
  it('keeps its own name, and says why, when the same words opened two turns or none was kept', () => {
    const prompts = new HostPrompts(undefined, receipts({ [digest('c')]: [link('S:source:c1'), link('S:source:c2')] }));
    const [twice, none, noPrompt] = prompts.restore([
      recordTurn('S:rec-3', [prompt('S:rec-3', 'r3', digest('c'))]),
      recordTurn('S:rec-4', [prompt('S:rec-4', 'r4', digest('d'))]),
      recordTurn('S:rec-5', [reply('S:rec-5', 'm5')]),
    ]);
    expect([twice!.id, none!.id, noPrompt!.id]).toEqual(['S:rec-3', 'S:rec-4', 'S:rec-5']);
    expect([prompts.missOf('S:rec-3'), prompts.missOf('S:rec-4'), prompts.missOf('S:rec-5')]).toEqual(['ambiguous', 'no-receipt', 'not-a-prompt']);
  });
  it('learns the names from the running turn before the host has kept them', () => {
    const prompts = new HostPrompts(undefined, receipts({}));
    prompts.learn({ id: 'S:source:e', referenceId: 'source:e', seq: 0, initiator: 'user',
      items: [{ ...prompt('S:source:e', 'live-1', digest('e')), _meta: { [HOST_PROMPT_HASH]: digest('e'), guguNativeMessageId: 'uuid-e' } }] } as TranscriptTurn);
    expect(prompts.restore([recordTurn('S:rec-6', [prompt('S:rec-6', 'uuid-e', digest('e'))])]).map(turn => turn.id)).toEqual(['S:source:e']);
  });
  it('joins a record turn opened by a prompt sent into the running turn to that turn, the same object while nothing changes', () => {
    const prompts = new HostPrompts(undefined, receipts({ [digest('f')]: [link('S:source:f')], [digest('g')]: [link('S:source:f', false)] }));
    const record = [recordTurn('S:rec-7', [prompt('S:rec-7', 'r7', digest('f')), reply('S:rec-7', 'm7')]),
      recordTurn('S:rec-8', [prompt('S:rec-8', 'r8', digest('g')), reply('S:rec-8', 'm8')])];
    const joined = prompts.restore(record);
    expect(joined.map(turn => turn.id)).toEqual(['S:source:f']);
    expect(joined[0]!.items.map(item => item.id)).toEqual(['S:source:f:message:r7', 'S:source:f:message:m7', 'S:source:f:message:r8', 'S:source:f:message:m8']);
    expect(prompts.restore(record)[0]).toBe(joined[0]);
  });
});
