import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { HOST_PROMPT_HASH } from '../acp/native-prompt-key';
import type { PromptTurn } from '../acp/native-prompt';
import { HostPrompts } from './host-prompts';
import { InsertEchoes } from './insert-echoes';
import type { RecordEntry, SessionRecordSource } from './contract';
import { memoryTurnStore } from './test-support';
import { TurnFold } from './turn-fold';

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
  it('keeps its own name when the same words opened two turns, or none was kept, or no prompt opened it', () => {
    const prompts = new HostPrompts(undefined, receipts({ [digest('c')]: [link('S:source:c1'), link('S:source:c2')] }));
    const [twice, none, noPrompt] = prompts.restore([
      recordTurn('S:rec-3', [prompt('S:rec-3', 'r3', digest('c'))]),
      recordTurn('S:rec-4', [prompt('S:rec-4', 'r4', digest('d'))]),
      recordTurn('S:rec-5', [reply('S:rec-5', 'm5')]),
    ]);
    expect([twice!.id, none!.id, noPrompt!.id]).toEqual(['S:rec-3', 'S:rec-4', 'S:rec-5']);
  });
  it('learns the names from the running turn before the host has kept them', () => {
    const prompts = new HostPrompts(undefined, receipts({}));
    prompts.learn({ id: 'S:source:e', referenceId: 'source:e', seq: 0, initiator: 'user',
      items: [{ ...prompt('S:source:e', 'live-1', digest('e')), _meta: { [HOST_PROMPT_HASH]: digest('e'), guguNativeMessageId: 'uuid-e' } }] } as TranscriptTurn);
    expect(prompts.restore([recordTurn('S:rec-6', [prompt('S:rec-6', 'uuid-e', digest('e'))])]).map(turn => turn.id)).toEqual(['S:source:e']);
  });
  it('takes the runtime\'s name once it learns the agent\'s id for the prompt, after the same words made the receipt ambiguous', () => {
    // An ACP v1 agent names the person's message only in its prompt response, at the end of the turn: the record's copy
    // is read before then, when the receipt alone cannot tell the two same-words turns apart.
    const prompts = new HostPrompts(undefined, receipts({ [digest('h')]: [link('S:source:h1'), link('S:source:h2')] }));
    const record = [recordTurn('S:entry-2', [prompt('S:entry-2', 'entry-2', digest('h')), reply('S:entry-2', 'm2')])];
    expect(prompts.restore(record).map(turn => turn.id)).toEqual(['S:entry-2']);
    prompts.learn({ id: 'S:source:h2', referenceId: 'source:h2', seq: 1, initiator: 'user',
      items: [{ ...prompt('S:source:h2', 'live-2', digest('h')), _meta: { [HOST_PROMPT_HASH]: digest('h'), guguNativeMessageId: 'entry-2' } }] } as TranscriptTurn);
    expect(prompts.restore(record).map(turn => turn.id)).toEqual(['S:source:h2']);
  });
  it('keeps both parts and the intervening record when a later receipt joins nonconsecutive rows', () => {
    const prompts = new HostPrompts(undefined, receipts({}, { a: link('S:live') }));
    const first = recordTurn('S:first', [prompt('S:first', 'a', digest('a')), tool('S:first', 'one')]);
    const middle = recordTurn('S:middle', [prompt('S:middle', 'x', digest('b'))]);
    const last = recordTurn('S:last', [prompt('S:last', 'b', digest('c')), tool('S:last', 'two')]);
    const input = [first, middle, last];
    expect(prompts.restore(input).map(turn => turn.id)).toEqual(['S:live', 'S:middle', 'S:last']);

    prompts.learn({ ...recordTurn('S:live', [prompt('S:live', 'a', digest('a')), prompt('S:live', 'b', digest('c'))]), referenceId: 'live' });
    const restored = prompts.restore(input);
    expect(restored.map(turn => turn.id)).toEqual(['S:live', 'S:middle']);
    const combined = restored[0]!;
    expect(combined.items.map(item => item.id)).toEqual(['S:live:message:a', 'S:live:tool:one', 'S:live:message:b', 'S:live:tool:two']);
    expect(prompts.restore(input)[0]).toBe(combined);
    const changed = { ...last, items: [...last.items, reply('S:last', 'answer')] };
    const next = prompts.restore([first, middle, changed]);
    expect(next[0]!.items.at(-1)?.id).toBe('S:live:message:answer');
    expect(next[1]).toBe(restored[1]);
  });

  it('keeps a joined turn open until its last part ends', () => {
    const prompts = new HostPrompts(undefined, receipts({}, { a: link('S:live'), b: link('S:live', false) }));
    const first = { ...recordTurn('S:first', [prompt('S:first', 'a', digest('a'))]), startedAt: 10, endedAt: 20 };
    const last = { ...recordTurn('S:last', [prompt('S:last', 'b', digest('b'))]), startedAt: 20 };
    delete last.outcome;
    const [open] = prompts.restore([first, last]);
    expect(open!.startedAt).toBe(10);
    expect(open!.outcome).toBeUndefined();
    expect(open!.endedAt).toBeUndefined();
    const [closed] = prompts.restore([first, { ...last, endedAt: 40, outcome: { kind: 'done' } }]);
    expect(closed!.endedAt).toBe(40);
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

// A turn is named by any message id the agent itself numbered in it, the person's or its own.
describe('a record turn takes the name of the runtime turn that held an agent message of it', () => {
  const runtimeTurn = (id: string, items: readonly unknown[]) => ({ id, referenceId: id.slice('S:'.length), seq: 0, initiator: 'user', items } as TranscriptTurn);
  it('when its prompt misses its receipt: an opencode prompt recorded part by part', () => {
    const prompts = new HostPrompts(undefined, receipts({}));
    // The runtime sent one prompt of two blocks; its receipt is of both, joined.
    prompts.learn(runtimeTurn('S:source:m', [prompt('S:source:m', 'client-1', digest('1')), reply('S:source:m', 'msg_agent_1')]));
    // The record holds each text part as a message of its own; the opening one's digest is of its own text.
    const record = recordTurn('S:rec-9', [prompt('S:rec-9', 'opencode:prt_a', digest('2')), prompt('S:rec-9', 'opencode:prt_b', digest('3')),
      reply('S:rec-9', 'msg_agent_1')]);
    const [named] = prompts.restore([record]);
    expect(named!.id).toBe('S:source:m');
  });
  it("from the host's copy, kept by the agent's id", () => {
    const named = new HostPrompts(undefined, receipts({}, { msg_agent_2: link('S:source:n') }))
      .restore([recordTurn('S:rec-10', [prompt('S:rec-10', 'opencode:prt_c', digest('4')), reply('S:rec-10', 'msg_agent_2')])]);
    expect(named.map(turn => turn.id)).toEqual(['S:source:n']);
  });
  it('the same words sent twice: two names, one for each turn', () => {
    const prompts = new HostPrompts(undefined, receipts({}));
    prompts.learn(runtimeTurn('S:source:p1', [prompt('S:source:p1', 'client-p1', digest('5')), reply('S:source:p1', 'msg_p1')]));
    prompts.learn(runtimeTurn('S:source:p2', [prompt('S:source:p2', 'client-p2', digest('5')), reply('S:source:p2', 'msg_p2')]));
    const named = prompts.restore([
      recordTurn('S:rec-11', [prompt('S:rec-11', 'copilot:u1#0', digest('5')), reply('S:rec-11', 'msg_p1')]),
      recordTurn('S:rec-12', [prompt('S:rec-12', 'copilot:u2#0', digest('5')), reply('S:rec-12', 'msg_p2')]),
    ]);
    expect(named.map(turn => turn.id)).toEqual(['S:source:p1', 'S:source:p2']);
  });
  it("by the id a record's prompt carries as the agent's (`guguNativeMessageId`), not its own line number", () => {
    // Codex: the record numbers the prompt by its line; the next line says the id the live receipt carried.
    const prompts = new HostPrompts(undefined, receipts({}));
    prompts.learn(runtimeTurn('S:source:t', [{ ...prompt('S:source:t', 'client-t', digest('b')),
      _meta: { [HOST_PROMPT_HASH]: digest('b'), guguNativeMessageId: 'codex-user-t' } }]));
    // Its receipt misses (another digest): only the id can name it.
    const recorded = { ...prompt('S:rec-15', 'codex:thread:1:1', digest('d')), _meta: { [HOST_PROMPT_HASH]: digest('d'), guguNativeMessageId: 'codex-user-t' } };
    expect(prompts.restore([recordTurn('S:rec-15', [recorded])]).map(turn => turn.id)).toEqual(['S:source:t']);
  });
  it('recognises a Codex creation input by its native receipt even when the record arrives before the live view', () => {
    const prompts = new HostPrompts();
    const first = 'S:creation:0';
    const native = 'codex-user-01';
    const copy = recordTurn('S:rec', [{ ...prompt('S:rec', 'codex:thread:1:13', digest('a')),
      _meta: { [HOST_PROMPT_HASH]: digest('a'), guguNativeMessageId: native } }]);
    const echoes = new InsertEchoes();
    echoes.sync([{ id: first, text: 'words', delivery: { state: 'receiving' as const } }, { id: 'later', text: 'words', delivery: { state: 'receiving' as const } }]);
    const read = () => echoes.read(0, 1, prompts.restore([copy]), seq => seq);
    read();
    expect(echoes.has(first)).toBe(false);
    prompts.learn(runtimeTurn('S:source:t', [{ ...prompt('S:source:t', first, digest('a')),
      _meta: { [HOST_PROMPT_HASH]: digest('a'), guguNativeMessageId: native } }]));
    read();
    expect(echoes.has(first)).toBe(false);
    prompts.learn(runtimeTurn('S:source:t', [{ ...prompt('S:source:t', first, digest('a')),
      _meta: { [HOST_PROMPT_HASH]: digest('a'), guguClientMessageId: first, guguNativeMessageId: native } }]));
    read();
    expect(echoes.has(first)).toBe(true);
    expect(echoes.has('later')).toBe(false);
  });
  it('restores the client id for the exact native input only, including two identical sends', () => {
    const first = { ...link('S:t1'), clientMessageId: 'S:creation:0' };
    const next = { ...link('S:t2'), clientMessageId: 'input-2' };
    const prompts = new HostPrompts(undefined, receipts({ [digest('a')]: [first, next] }, { u1: first, u2: next }));
    const copies = ['u1', 'u2', 'other'].map(id => recordTurn(id, [{ ...prompt(id, 'user', digest('a')),
      _meta: { [HOST_PROMPT_HASH]: digest('a'), guguNativeMessageId: id } }]));
    expect(prompts.restore(copies).map(t => {
      const item = t.items[0];
      return item?.kind === 'message' ? item._meta?.guguClientMessageId : undefined;
    })).toEqual(['S:creation:0', 'input-2', undefined]);
  });
  it("prefers the person's message id over the agent's own", () => {
    const prompts = new HostPrompts(undefined, receipts({}, { 'uuid-q': link('S:source:q'), msg_q: link('S:source:other') }));
    const [named] = prompts.restore([recordTurn('S:rec-13', [reply('S:rec-13', 'msg_q'), prompt('S:rec-13', 'uuid-q', digest('6'))])]);
    expect(named!.id).toBe('S:source:q');
  });
  it('never by an id the reducer made up', () => {
    const prompts = new HostPrompts(undefined, receipts({}));
    prompts.learn(runtimeTurn('S:source:r', [prompt('S:source:r', 'client-r', digest('7')), reply('S:source:r', 'auto:assistant:0')]));
    const [kept] = prompts.restore([recordTurn('S:rec-14', [prompt('S:rec-14', 'r14', digest('8')), reply('S:rec-14', 'auto:assistant:0')])]);
    expect(kept!.id).toBe('S:rec-14');
  });
});

it('keeps the intervening record and both named parts across a store boundary', async () => {
  const locator = { harness: 'codex' as const, providerSessionId: 'test', roots: [] };
  const message = (key: string, at: number): RecordEntry => ({
    key, at, event: { kind: 'message', role: 'user', messageId: key, text: key, _meta: { guguNativeMessageId: key } },
  });
  const end = (key: string, at: number): RecordEntry => ({ key, at, boundary: { kind: 'turn_end', stopReason: 'end_turn' } });
  let append!: (entries: RecordEntry[]) => void;
  const source: SessionRecordSource = {
    locator, stop() {},
    async start(events) {
      append = entries => events.onEntries(entries);
      append([message('a', 100), end('end-a', 200), message('x', 200), end('end-x', 200), message('b', 200)]);
    },
  };
  const journal: SessionRecordSource = { locator, async start() {}, stop() {} };
  const fold = new TurnFold(source, {
    sessionId: 'S', journal, turnStore: memoryTurnStore(), reopen: () => ({ source, journal }),
    promptTurns: receipts({}, { a: link('S:live'), b: link('S:live', false), c: link('S:next') }),
  });
  try {
    await fold.begin();
    const ids = (turn: TranscriptTurn) => turn.items.map(item => item.id);
    const before = fold.tail();
    expect(before.map(ids).map(items => items.length)).toEqual([2, 1]);
    expect(fold.storedCount).toBe(0);

    append([end('end-b', 300), message('c', 400)]);
    await fold.whenWritten();
    const stored = await fold.turns(0, fold.storedCount);
    expect(stored.map(ids)).toEqual(before.map(ids));
    expect(stored.map(turn => turn.seq)).toEqual([0, 1]);
    expect(fold.tail().map(turn => turn.id)).toEqual(['S:next']);
  } finally {
    await fold.dispose();
  }
});
