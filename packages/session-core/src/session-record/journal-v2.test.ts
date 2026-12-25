import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { transcriptTurnSchema, type TranscriptItem, type TranscriptTurn } from '../acp/models/turns/turn';
import type { RecordEntry } from './contract';
import { emptyRecordSource, foldJournal } from './journal-turns';
import { memoryTurnStore } from './test-support';
import { TurnFold } from './turn-fold';
import { decodeJournalTurn, encodeJournalTurn, hasRefs, journalV3Lines, journalV4Lines, resolveJournalTurn, shellOf, type JournalElement, type TranscriptPlace } from './journal-v2';
import { createGuguJournalSource } from './sources/gugu-journal';
import { createSessionRecordSource } from './index';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const T = 'S:turn:4';
const PLACE: TranscriptPlace = { path: '/r/rec.jsonl', read: true };
const sent = (text: string): TranscriptItem => ({ kind: 'message', id: 'ins-1', seq: 0, role: 'user', text, _meta: { guguClientMessageId: 'ins-1' } }) as TranscriptItem;
// As the runtime drew them, then without what they show (`shellOf`).
const shell = (kind: string, id: string, seq: number, extra: object = {}) => shellOf(({ kind, id, seq,
  ...(kind === 'thinking' ? { segmentId: 'g', status: 'done', startedAt: 1_000, text: 'drawn thoughts' } : {}),
  ...(kind === 'message' ? { text: 'drawn words' } : {}), ...extra }) as unknown as TranscriptItem);
const ref = (r: string, s: TranscriptItem, more: object = {}): JournalElement => ({ r, s, ...more }) as JournalElement;
const line = (items: JournalElement[], extra: object = {}) =>
  decodeJournalTurn({ id: T, seq: 4, initiator: 'user', startedAt: 1_000, endedAt: 2_000, outcome: { kind: 'done' }, items, ...extra })!;
const words = (turn: TranscriptTurn) => turn.items.map((item) => item.kind === 'message' || item.kind === 'thinking' ? item.text
  : item.kind === 'session-notice' ? `[${item.detail}]` : `${item.kind}:${(item as { outputText?: string }).outputText ?? ''}`);
const record = (items: object[]): TranscriptTurn => ({ id: 'rec-4', seq: 0, initiator: 'user', startedAt: 1_000, items } as unknown as TranscriptTurn);
const said = (id: string, text: string, kind = 'message') => ({ kind, id: `rec-4:${kind}:${id}`, seq: 3, role: 'assistant', text });

describe('a v2 journal turn drawn from the transcript', () => {
  const journal = line([
    { o: sent('look') },
    ref('message:m1', shell('thinking', `${T}:thinking:m1`, 1), { t: 'thinking' }),
    ref('message:m1', shell('message', `${T}:message:m1`, 2, { role: 'assistant' }), { t: 'text', to: 5 }),
    { o: { ...sent('wait'), id: 'ins-2', _meta: { guguClientMessageId: 'ins-2' } } as TranscriptItem },
    ref('message:m1', shell('message', `${T}:message:m1~ins-2`, 2, { role: 'assistant' }), { t: 'text', from: 5, len: 11 }),
    ref('tool:c1', shell('read-tool-call', `${T}:tool:c1`, 3, { toolCallId: 'c1', title: 'Read', status: 'done' })),
  ]);

  it('holds no words of the agent, only shells that say what they refer to', () => {
    expect(hasRefs(journal)).toBe(true);
    expect(words(journal)).toEqual(['look', '', '', 'wait', '', 'read-tool-call:']);
    // Each shell is a valid item: the fold keeps journal turns in its checkpoint as items.
    for (const item of journal.items) expect(transcriptTurnSchema.safeParse({ ...journal, items: [item] }).success, item.kind).toBe(true);
  });

  it('takes each reference from the transcript, joined across its items and cut where a message was sent into it', () => {
    const rec = record([said('m1', 'deep', 'thinking'), said('m1', 'hello'), said('m1', ' world'),
      { kind: 'read-tool-call', id: 'rec-4:tool:c1', seq: 9, toolCallId: 'c1', title: 'Read', status: 'done', outputText: 'the whole output' }]);
    const { turn, missing } = resolveJournalTurn(journal, [rec], true, PLACE);
    expect(missing).toEqual([]);
    expect(words(turn)).toEqual(['look', 'deep', 'hello', 'wait', ' world', 'read-tool-call:the whole output']);
    // Under the ids and places the journal drew them with.
    expect(turn.items.map((item) => item.id)).toEqual(journal.items.map((item) => item.id));
    expect(turn.items.some((item) => JSON.stringify(item).includes('guguRef'))).toBe(false);
  });

  it('leaves out what the transcript does not hold while it may catch up, and says what was not found once settled', () => {
    const rec = record([said('m1', 'deep', 'thinking'), said('m1', 'hello')]);
    const waiting = resolveJournalTurn(journal, [rec], false, PLACE);
    expect(words(waiting.turn)).toEqual(['look', 'deep', 'hello', 'wait']);
    expect(waiting.missing).toEqual(['message:m1/text', 'tool:c1']);
    const settled = resolveJournalTurn(journal, [rec], true, PLACE);
    expect(words(settled.turn)).toEqual(['look', 'deep', 'hello', 'wait', '',
      '[transcript file /r/rec.jsonl: message:m1 has 5 characters, 11 were drawn]', '[transcript file /r/rec.jsonl: tool:c1 not found]']);
  });

  it('says no transcript file was found when there is none, naming where it looked', () => {
    const { turn } = resolveJournalTurn(journal, [], true, { path: '/r/rec.jsonl', read: false });
    expect(words(turn).filter((one) => one.startsWith('['))).toEqual(Array(4).fill('[transcript file not found: /r/rec.jsonl]'));
  });

  it('draws a reference written final as not found at once, and asks nothing more for it', () => {
    const final = line([ref('tool:c1', shell('tool', `${T}:tool:c1`, 3, { toolCallId: 'c1' }), { final: true })]);
    const { turn, missing } = resolveJournalTurn(final, [], false, PLACE);
    expect(missing).toEqual([]);
    expect(words(turn)).toEqual(['[transcript file /r/rec.jsonl: tool:c1 not found]']);
  });
});

describe('the answer a person gave on an approval card', () => {
  it('is kept by the journal and stays on the call read back from the transcript', () => {
    const approval = { title: 'ls', about: 'command', answer: 'reject_once', note: 'wait' };
    const call = { kind: 'execute-tool-call', id: 'rec-4:tool:c', seq: 1, toolCallId: 'c', title: 'ls', command: 'ls', status: 'error' } as TranscriptItem;
    const drawn = { ...call, id: 'live:tool:c', approval } as TranscriptItem;
    const journal = decodeJournalTurn(encodeJournalTurn(record([drawn]), true))!;
    expect(resolveJournalTurn(journal, [record([call])], true, PLACE).turn.items).toEqual([expect.objectContaining({ id: 'live:tool:c', command: 'ls', approval })]);
  });
});

describe('a turn that failed with the harness\u2019s own notice', () => {
  // As recorded when a request is refused (claude `isApiErrorMessage`): the runtime drew the notice as the agent\u2019s text and
  // journaled a reference to it; reading the record, the notice is the turn's outcome and no item holds its words.
  const notice = 'API Error: 400 not enough credits. (request id: 1)';
  const failed = { kind: 'error', reason: 'prompt_failed', detail: notice, said: notice } as const;
  const journal = (len: number) => line([{ o: sent('go') }, ref('message:m9', shell('message', `${T}:message:m9`, 1, { role: 'assistant' }), { t: 'text', len })], { outcome: failed });
  const rec = { ...record([]), outcome: failed } as TranscriptTurn;

  it('draws no not-found line for the notice', () => {
    const { turn, missing } = resolveJournalTurn(journal(notice.length), [rec], true, PLACE);
    expect(missing).toEqual([]);
    expect(words(turn)).toEqual(['go']);
  });

  it('still says a reply was not found when what is missing is something else', () => {
    const { turn, missing } = resolveJournalTurn(journal(notice.length + 7), [rec], true, PLACE);
    expect(missing).toEqual(['message:m9/text']);
    expect(words(turn)).toEqual(['go', '[transcript file /r/rec.jsonl: message:m9 not found]']);
  });
});

describe('background command completion after its launch turn ends', () => {
  const done = { kind: 'background-command-done-tool-call', id: `${T}:tool:command-done:launch`, seq: 2,
    toolCallId: 'command-done:launch', launchToolCallId: 'launch', name: 'run job', title: 'run job', status: 'done',
    outcome: 'completed', summary: 'finished', at: 9_000, completedAt: 9_000 } as const;
  const old = ref('done:command-done:launch', shellOf(done));
  const launch = { kind: 'execute-tool-call', id: `${T}:tool:launch`, seq: 1, toolCallId: 'launch',
    title: 'run job', status: 'done', backgroundTaskDone: true } as const;

  it('keeps the entire derived row and looks up only the actual command', () => {
    const encoded = encodeJournalTurn(record([launch, done]), true);
    expect(encoded.items).toEqual([{ r: 'tool:launch', s: launch }, { o: done }]);
    const decoded = decodeJournalTurn(encoded)!;
    const actual = record([{ ...launch, outputText: 'recorded launch' }]);
    const result = resolveJournalTurn(decoded, [actual], true, PLACE);
    expect(result.missing).toEqual([]);
    expect(result.turn.items).toEqual([{ ...launch, outputText: 'recorded launch' }, done]);
  });

  it('reads older completion shells without borrowing a later turn or replacing a corrected outcome', () => {
    const journal = line([old]);
    expect(hasRefs(journal)).toBe(false);
    expect(journal.items).toEqual([done]);
    const earlier = { ...record([{ ...done, outcome: 'failed', summary: 'older' }]), id: T };
    const later = { ...record([said('other', 'later')]), id: 'other', startedAt: 9_000 };
    const folded = foldJournal([earlier, later], [journal], PLACE, true);
    expect(folded.map(item => item.turn.id)).toEqual([T, 'other']);
    expect(folded[0]!.turn.items).toEqual([done]);
    expect(folded[0]!.missing).toBeUndefined();
    expect(resolveJournalTurn(line([ref('done:command-done:launch', shellOf(done), { final: true })]), [], true, PLACE).turn.items).toEqual([done]);
  });

  it('preserves a nested completion beside a truly missing launch', () => {
    const group = shell('tool-group', 'group', 0, { children: [ref('tool:launch', launch), old] });
    const resolved = resolveJournalTurn(line([ref('group:group', group)]), [], true, PLACE);
    expect(resolved.missing).toEqual(['tool:launch']);
    expect(resolved.turn.items[0]).toMatchObject({ kind: 'tool-group', children: [
      { kind: 'session-notice', code: 'transcript-entry-missing', effectiveValue: 'tool:launch' }, done,
    ] });
  });
});

// gugu-dev#2927, as Claude Code 2.1.336 streamed and wrote it: the adapter's compaction is its `compacting` status frame's
// uuid, which no transcript holds; the transcript holds the compaction as its `compact_boundary` line. The adapter names
// that line live (`recordId`), and the compaction is referred to by it.
describe('a Claude compaction referred to by its transcript line', () => {
  const compaction = (compactionId: string) => ({ kind: 'compaction', id: `${T}:compaction:28530bae`, seq: 1, compactionId, status: 'completed',
    summary: 'drawn summary', startedAt: 1_000 }) as TranscriptItem;
  const turnOf = (item: TranscriptItem) => ({ id: T, seq: 4, initiator: 'user', startedAt: 1_000, endedAt: 2_000, outcome: { kind: 'done' }, items: [item] }) as TranscriptTurn;
  const rec = record([{ kind: 'compaction', id: 'rec-4:compaction:fc266b6a', seq: 0, compactionId: 'fc266b6a', status: 'completed', summary: 'record summary',
    startedAt: 1_000, trigger: 'manual', preTokens: 120 }]);

  it.each([
    ['the line the adapter named', 'fc266b6a', ['compaction:record summary'], []],
    // A host on an adapter that does not name the line (#6124 came with the newest ones only).
    ['the status frame of an adapter that names no line', '28530bae', ['compaction:drawn summary'], []],
  ] as const)('under %s', (_case, compactionId, drawn, missing) => {
    const journal = decodeJournalTurn(encodeJournalTurn(turnOf(compaction(compactionId)), true))!;
    const resolved = resolveJournalTurn(journal, [rec], true, PLACE);
    expect(resolved.turn.items.map((item) => item.kind === 'compaction' ? `compaction:${item.summary}` : `[${(item as { detail?: string }).detail}]`)).toEqual(drawn);
    expect(resolved.missing).toEqual(missing);
  });

  it('is written whole when a format 3 journal is migrated, as the runtime drew it (`journalV4Lines`)', async () => {
    const turn = encodeJournalTurn(turnOf(compaction('28530bae')), true);
    const v3 = [
      JSON.stringify({ k: 'head', v: 3, journalId: 'J', sessionId: 'S', createdAt: 1 }),
      JSON.stringify({ k: 'source', seq: 0, at: 1, harness: 'claude', providerSessionId: 'C' }),
      JSON.stringify({ k: 'turn', key: `${T}@1000`, at: 1_000, src: 0, turn }),
    ];
    const migrate = async (lines: readonly string[]) => { const out: string[] = []; for await (const one of journalV4Lines(lines, new Set([0]))) out.push(one); return out; };
    const v4 = await migrate(v3);
    const [head, , migrated] = v4.map((one) => JSON.parse(one) as Record<string, unknown>);
    expect(head).toMatchObject({ k: 'head', v: 4 });
    expect(migrated).toEqual({ k: 'turn', key: `${T}@1000`, at: 1_000, turn: { ...turn, items: [{ o: compaction('28530bae') }] } });
    const journal = decodeJournalTurn((migrated as { turn: Parameters<typeof decodeJournalTurn>[0] }).turn)!;
    expect(resolveJournalTurn(journal, [rec], true, PLACE)).toEqual({ turn: turnOf(compaction('28530bae')), missing: [] });
    expect(await migrate(v4)).toEqual(v4);
  });

  it('in a group, is written whole beside the calls that stay references; a group of only whole items is whole', async () => {
    const call = { kind: 'read-tool-call', id: `${T}:tool:c1`, seq: 2, toolCallId: 'c1', title: 'Read', status: 'done', outputText: 'out' } as TranscriptItem;
    const group = (children: TranscriptItem[]) => ({ kind: 'tool-group', id: `${T}:group:1`, seq: 1, children }) as unknown as TranscriptItem;
    const migrate = async (item: TranscriptItem) => {
      const lines = [JSON.stringify({ k: 'turn', key: `${T}@1000`, at: 1_000, src: 0, turn: encodeJournalTurn(turnOf(item), true) })];
      const out: string[] = []; for await (const one of journalV4Lines(lines, new Set([0]))) out.push(one);
      return (JSON.parse(out[0]!) as { turn: { items: JournalElement[] } }).turn.items;
    };
    const [mixed] = await migrate(group([compaction('28530bae'), call]));
    expect(mixed).toMatchObject({ r: `group:${T}:group:1`, s: { children: [{ o: compaction('28530bae') }, { r: 'tool:c1' }] } });
    expect(await migrate(group([compaction('28530bae')]))).toEqual([{ o: group([compaction('28530bae')]) }]);
  });
});

describe('foldJournal with v2 turns', () => {
  const first = line([{ o: sent('one') }, ref('message:a', shell('message', `${T}:message:a`, 1, { role: 'assistant' }), { t: 'text' })]);
  const second = decodeJournalTurn({ ...line([{ o: sent('two') }]), id: 'S:turn:5', startedAt: 3_000, endedAt: 4_000, items: [{ o: sent('two') }] })!;

  it('tells a reference missing only once the session went on past its turn', () => {
    expect(foldJournal([], [first], PLACE)[0]!.missing).toBeUndefined();
    const folded = foldJournal([], [first, second], PLACE);
    expect(folded[0]!.missing).toEqual(['message:a/text']);
    expect(folded[1]!.missing).toBeUndefined();
  });
});

describe('the journal source', () => {
  it('reads a v2 journal on from the v1 file its head names, as long as it was, and a revert line', async () => {
    const root = await mkdtemp(join(tmpdir(), 'journal-v2-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const v1 = JSON.stringify({ id: 'S:turn:0@1', at: 1, turn: { id: 'S:turn:0', seq: 0, initiator: 'user', startedAt: 1, items: [] } }) + '\n';
    // Written to v1 after the v2 file was made: not part of the history v2 goes on from.
    const late = JSON.stringify({ id: 'S:turn:9@9', at: 9, turn: { id: 'S:turn:9', seq: 0, initiator: 'user', startedAt: 9, items: [] } }) + '\n';
    await writeFile(join(root, 'S.jsonl'), v1 + late);
    await writeFile(join(root, 'S.v2.jsonl'), [
      { k: 'head', v: 2, journalId: 'j1', sessionId: 'S', createdAt: 2, prefix: { v1: 'S.jsonl', size: Buffer.byteLength(v1) } },
      { k: 'source', seq: 0, harness: 'claude', providerSessionId: 'P', at: 2 },
      { k: 'turn', key: 'S:turn:1@3', at: 3, turn: { id: 'S:turn:1', seq: 1, initiator: 'user', startedAt: 3, items: [{ o: sent('hi') }, ref('tool:c', shell('tool', 'S:turn:1:tool:c', 1, { toolCallId: 'c' }))] } },
      { k: 'revert', anchor: 'u-1', startedAt: 3, at: 4 },
    ].map((one) => JSON.stringify(one) + '\n').join(''));
    const source = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [root] });
    cleanups.push(() => source.stop());
    const entries: RecordEntry[] = [];
    await source.start({ onEntries: (batch) => entries.push(...batch), onReset: () => {} });
    expect(entries.map((entry) => entry.key)).toEqual(['gugu:S:turn:0@1', 'gugu-source:0', 'gugu:S:turn:1@3', 'gugu-revert:4:u-1']);
    // The record its turns refer into, as the fold learns it (`TurnFoldDeps.onRecordNamed`).
    expect(entries[1]!.record).toEqual({ seq: 0, at: 2, providerSessionId: 'P' });
    expect(entries[2]!.committed && hasRefs(entries[2]!.committed)).toBe(true);
    expect(entries[3]!.revert).toEqual({ anchor: 'u-1', startedAt: 3 });
  });
});

describe('the fold with a v2 journal', () => {
  /** Gugu's journal, fed by the test as the host appends to it. */
  const fedJournal = () => {
    let take: ((entries: RecordEntry[]) => void) | null = null;
    const lines: RecordEntry[] = [];
    return {
      locator: { harness: 'gugu' as const, providerSessionId: 'S', roots: [] as string[] },
      async start(events: { onEntries: (entries: RecordEntry[]) => void }) { take = events.onEntries; if (lines.length) take(lines); },
      stop() {},
      append(entry: RecordEntry) { lines.push(entry); take?.([entry]); },
    };
  };
  const turnLine = (n: number, items: JournalElement[], anchor?: string): RecordEntry => {
    const id = `S:turn:${n}`;
    const opened = anchor ? [{ o: { ...sent(`ask ${n}`), id: `${id}:message:u`, revertAnchor: anchor } as TranscriptItem }] : [];
    return { key: `gugu:${id}@${n}`, at: n * 1_000,
      committed: decodeJournalTurn({ id, seq: n, initiator: 'user', startedAt: n * 1_000, endedAt: n * 1_000 + 500, outcome: { kind: 'done' }, items: [...opened, ...items] })! };
  };
  const call = (n: number) => ref(`tool:c${n}`, shell('read-tool-call', `S:turn:${n}:tool:c${n}`, 1, { toolCallId: `c${n}`, title: 'Read', status: 'done' }));
  const open = async (journal: ReturnType<typeof fedJournal>) => {
    const record = emptyRecordSource({ harness: 'claude', providerSessionId: 'P', roots: [] });
    const fold = new TurnFold(record, { sessionId: 'S', journal, turnStore: memoryTurnStore(),
      reopen: () => ({ source: emptyRecordSource({ harness: 'claude', providerSessionId: 'P', roots: [] }), journal }) });
    cleanups.push(() => fold.dispose());
    await fold.begin();
    return fold;
  };

  it('holds a turn whose reference the record does not hold until its line is written again with what was drawn', async () => {
    const journal = fedJournal();
    journal.append(turnLine(1, [call(1)]));
    journal.append(turnLine(2, [{ o: sent('two') }]));
    const fold = await open(journal);
    const told: unknown[] = [];
    fold.subscribe((change) => { if (change.missing) told.push(...change.missing); });
    expect(fold.missingRefs()).toEqual([{ line: 'S:turn:1@1', refs: ['tool:c1'] }]);
    expect(fold.storedCount).toBe(0);
    // The host writes the turn again, the call as the runtime drew it.
    const drawn = { kind: 'read-tool-call', id: 'S:turn:1:tool:c1', seq: 1, toolCallId: 'c1', title: 'Read', status: 'done', outputText: 'as drawn' } as TranscriptItem;
    journal.append(turnLine(1, [{ o: drawn }]));
    journal.append(turnLine(3, [{ o: sent('three') }]));
    await fold.whenWritten();
    expect(fold.missingRefs()).toEqual([]);
    expect(told).toEqual([]);
    expect(fold.storedCount).toBe(2);
    const stored = (await fold.segment(0)).turns;
    expect(stored.map(words)).toEqual([['read-tool-call:as drawn'], ['two']]);
  });

  it('tells a reference missing once, when the session goes on past its turn', async () => {
    const journal = fedJournal();
    journal.append(turnLine(1, [{ o: sent('one') }]));
    const fold = await open(journal);
    const told: unknown[] = [];
    fold.subscribe((change) => { if (change.missing) told.push(...change.missing); });
    journal.append(turnLine(2, [call(2)]));
    expect(told).toEqual([]);
    journal.append(turnLine(3, [{ o: sent('three') }]));
    journal.append(turnLine(4, [{ o: sent('four') }]));
    expect(told).toEqual([{ line: 'S:turn:2@2', refs: ['tool:c2'] }]);
  });

  describe('a turn a message was sent into, the record writing what came after it as a turn of its own (a steer)', () => {
    // A Claude record as its agent writes it, line by line: the fold reads on from where it was as each part is written.
    const at = (seconds: number) => new Date(Date.UTC(2026, 11, 17, 9, 35, seconds)).toISOString();
    const T0 = Date.parse(at(0));
    let parent: string | null = null;
    const lines = (...parts: Array<['user', string, number] | ['assistant', string, number, string?]>) => parts.map(([type, id, seconds, stop]) => {
      const uuid = `${type}-${id}`;
      const line = { type, uuid, parentUuid: parent, sessionId: 'P', timestamp: at(seconds), isSidechain: false, version: '2.1.0',
        message: type === 'user' ? { role: 'user', content: `ask ${id}` }
          : { id: `msg_${id}`, role: 'assistant', content: [{ type: 'text', text: `said ${id}` }], stop_reason: stop ?? 'end_turn' } };
      parent = uuid;
      return `${JSON.stringify(line)}\n`;
    }).join('');
    const said = (id: string) => ref(`message:msg_${id}`, shell('message', `S:turn:1:message:msg_${id}`, 1, { role: 'assistant' }), { t: 'text', len: `said ${id}`.length });
    const sentAt = (id: string, seconds: number) => ({ o: { ...sent(`ask ${id}`), id: `u-${id}`, at: T0 + seconds * 1_000,
      _meta: { guguClientMessageId: `u-${id}`, guguNativeMessageId: `user-${id}` } } as TranscriptItem });
    const turn = (n: number, from: number, to: number, items: JournalElement[], outcome: 'done' | 'cancelled' = 'done'): RecordEntry => {
      const id = `S:turn:${n}`;
      return { key: `gugu:${id}@${T0 + from * 1_000}`, at: T0 + from * 1_000, committed: decodeJournalTurn({ id, seq: n, initiator: 'user',
        startedAt: T0 + from * 1_000, endedAt: T0 + to * 1_000, outcome: { kind: outcome }, items })! };
    };
    const open = async () => {
      parent = null;
      const dir = await mkdtemp(join(tmpdir(), 'claude-steer-'));
      cleanups.push(() => rm(dir, { recursive: true, force: true }));
      const path = join(dir, 'P.jsonl');
      await writeFile(path, '');
      const locator = { harness: 'claude' as const, providerSessionId: 'P', roots: [dir], recordPath: path };
      const journal = fedJournal();
      const sources = () => ({ source: createSessionRecordSource(locator, { tailDriver: 'external' }), journal });
      const first = sources();
      // The host's receipt of the message that opened the turn, as it keeps one: the record's copy of the turn is named by it.
      const promptTurns = { byReceipt: () => [], byNativeId: (nativeId: string) => nativeId === 'user-a'
        ? { turn: 'S:turn:1', referenceId: 'turn:1', opened: true, clientMessageId: 'u-a' } : undefined };
      const fold = new TurnFold(first.source, { sessionId: 'S', journal, journalPrimary: true, turnStore: memoryTurnStore(), reopen: sources,
        hostPrompts: () => undefined, promptTurns });
      cleanups.push(() => fold.dispose());
      const write = async (text: string) => { await appendFile(path, text); await fold.catchUp(); await fold.whenWritten(); };
      return { fold, journal, write, path };
    };
    const drawnOf = async (fold: TurnFold) => [...(fold.storedCount > 0 ? (await fold.segment(0)).turns : []), ...fold.tail()]
      .filter((one) => one.id === 'S:turn:1').map((one) => words(one).filter((word) => !word.startsWith('ask ')));

    it('draws what the agent said after one message sent into it, written after the record ended the part before', async () => {
      const { fold, journal, write } = await open();
      journal.append(turn(1, 0, 9, [sentAt('a', 0), sentAt('b', 3), said('a'), said('b')]));
      await fold.begin();
      await write(lines(['user', 'a', 1], ['assistant', 'a', 2]));
      // The record ended the part before the message sent into the turn: what came after it is still to come, not missing.
      expect(await drawnOf(fold)).toEqual([['said a']]);
      expect(fold.storedCount).toBe(0);
      await write(lines(['user', 'b', 5], ['assistant', 'b', 8]));
      expect(await drawnOf(fold)).toEqual([['said a', 'said b']]);
      expect(fold.missingRefs()).toEqual([]);
    });

    it('draws what the agent said after each of two messages sent into it', async () => {
      const { fold, journal, write } = await open();
      journal.append(turn(1, 0, 12, [sentAt('a', 0), sentAt('b', 3), sentAt('c', 6), said('a'), said('b'), said('c')]));
      await fold.begin();
      await write(lines(['user', 'a', 1], ['assistant', 'a', 2]));
      expect(await drawnOf(fold)).toEqual([['said a']]);
      await write(lines(['user', 'b', 4], ['assistant', 'b', 5]));
      expect(await drawnOf(fold)).toEqual([['said a', 'said b']]);
      expect(fold.storedCount).toBe(0);
      await write(lines(['user', 'c', 7], ['assistant', 'c', 11]));
      expect(await drawnOf(fold)).toEqual([['said a', 'said b', 'said c']]);
      expect(fold.missingRefs()).toEqual([]);
    });

    it('a cancelled last turn the record does not hold all of, no message sent into it: settled as the record ends it, what it lacks told for the fill', async () => {
      const { fold, journal, write, path } = await open();
      journal.append(turn(1, 0, 4, [sentAt('a', 0), said('a'), said('gone')], 'cancelled'));
      await fold.begin();
      await write(lines(['user', 'a', 1], ['assistant', 'a', 2, 'stop_sequence']));
      expect(await drawnOf(fold)).toEqual([['said a', `[transcript file ${path}: message:msg_gone not found]`]]);
      expect(fold.missingRefs().map(({ refs }) => refs)).toEqual([['message:msg_gone/text']]);
    });
  });

  // A product session (its record trimmed to its messages, `claude-steer-receipt`), folded from `journal`, its journal file.
  const SESSION = '5e55a0a0-0000-4000-8000-000000000001';
  const RECORD = 'c1a0de00-0000-4000-8000-000000000002';
  const fixture = (name: string) => new URL(`./__fixtures__/claude-steer-receipt/${name}`, import.meta.url);
  async function foldProduct(journal: string): Promise<TranscriptTurn[]> {
    const dir = await mkdtemp(join(tmpdir(), 'claude-steer-receipt-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, 'journal'));
    await mkdir(join(dir, 'claude'));
    await writeFile(join(dir, 'journal', `${SESSION}.v2.jsonl`), journal);
    await copyFile(fixture('record.jsonl'), join(dir, 'claude', `${RECORD}.jsonl`));
    const rows = JSON.parse(await readFile(fixture('receipts.json'), 'utf8')) as Array<[string, string, string]>;
    const kept = (kind: string, key: string) => rows.find(([one, at]) => one === kind && at === key)?.[2];
    const journalAt = { harness: 'gugu' as const, providerSessionId: SESSION, roots: [join(dir, 'journal')] };
    const recordAt = { harness: 'claude' as const, providerSessionId: RECORD, roots: [dir], recordPath: join(dir, 'claude', `${RECORD}.jsonl`) };
    const sources = () => ({ source: createSessionRecordSource(recordAt, { tailDriver: 'external' }), journal: createSessionRecordSource(journalAt, { tailDriver: 'external' }) });
    const first = sources();
    const fold = new TurnFold(first.source, { sessionId: SESSION, journal: first.journal, journalPrimary: true, turnStore: memoryTurnStore(), reopen: sources,
      hostPrompts: (digest: string) => { const one = kept('prompt', digest); return one === undefined ? undefined : JSON.parse(one); },
      promptTurns: { byReceipt: (digest: string) => JSON.parse(kept('turns', digest) ?? '[]'),
        byNativeId: (nativeId: string) => { const one = kept('turn-id', nativeId); return one === undefined ? undefined : JSON.parse(one); } } });
    cleanups.push(() => fold.dispose());
    await fold.begin();
    return [...(fold.storedCount > 0 ? (await fold.segment(0)).turns : []), ...fold.tail()];
  }

  it('reads a Claude session whole, a message sent into its turn: the reply after it, its part named by the reply\'s receipt, is drawn', async () => {
    // The record wrote the message sent in as a turn of its own, with no receipt; the agent's reply in it has one, so
    // both parts are joined as the turn the journal holds (`HostPrompts.restore`). The joined turn leaves memory with
    // both of the record's turns, not the first alone.
    const turns = await foldProduct(await readFile(fixture('journal.v2.jsonl'), 'utf8'));
    const said = turns.flatMap((turn) => turn.items).filter((item) => item.kind === 'message' && item.role === 'assistant')
      .map((item) => (item as { text: string }).text);
    expect(said).toEqual(['CL1-3xm84 and CL2-rcdd6.', 'CL3-azsk2.']);
    expect(JSON.stringify(turns)).not.toContain('not found');
  });

  // @@@journal-version: the same journal migrated to format 3 (`journalV3Lines`) folds to the same turns, turn by turn.
  it('folds a product journal of format 2 the same once it is migrated to format 3, and migrating it again changes nothing', async () => {
    const v2 = await readFile(fixture('journal.v2.jsonl'), 'utf8');
    const migrate = async (text: string) => {
      const out: string[] = [];
      for await (const one of journalV3Lines(text.split('\n'), { harness: 'claude', providerSessionId: RECORD }, 5)) out.push(one);
      return out.map((one) => `${one}\n`).join('');
    };
    const v3 = await migrate(v2);
    const lines = v3.trim().split('\n').map((one) => JSON.parse(one) as Record<string, unknown>);
    expect(lines.map((line) => [line.k, line.v ?? line.seq ?? line.src, 'recorded' in line])).toEqual([['head', 3, false], ['source', 0, false], ['turn', 0, false]]);
    expect(lines[1]).toEqual({ k: 'source', seq: 0, at: 5, harness: 'claude', providerSessionId: RECORD });
    expect(await migrate(v3)).toBe(v3);
    expect(await foldProduct(v3)).toEqual(await foldProduct(v2));
  });

  it('reads a revert line: the turn of its message and those after it leave, the last kept says how many', async () => {
    const journal = fedJournal();
    journal.append(turnLine(1, [{ o: sent('one') }], 'u-1'));
    journal.append(turnLine(2, [{ o: sent('two') }], 'u-2'));
    journal.append(turnLine(3, [{ o: sent('three') }], 'u-3'));
    journal.append({ key: 'gugu-revert:9:u-2', at: 9_000, revert: { anchor: 'u-2', startedAt: 2_000 } });
    const fold = await open(journal);
    const shown = fold.tail();
    expect(shown.map((turn) => turn.id)).toEqual(['S:turn:1']);
    expect(shown[0]!.items.map((item) => item.kind === 'session-notice' ? `${item.code}:${item.effectiveValue}` : item.kind)).toEqual(['message', 'message', 'history-reverted:2']);
  });
});

describe('a turn written as its line (encodeJournalTurn)', () => {
  // As the runtime drew it: the person's message, the agent's thinking and words cut by a message sent into them, a
  // grouped call, and a notice of gugu's own.
  const drawn = {
    id: T, seq: 4, initiator: 'user', startedAt: 1_000, endedAt: 2_000, outcome: { kind: 'done' },
    items: [
      { kind: 'message', id: `${T}:message:u1`, seq: 0, role: 'user', text: 'look', _meta: { guguNativeMessageId: 'u1' } },
      { kind: 'thinking', id: `${T}:thinking:m1`, seq: 1, segmentId: 'g', status: 'done', startedAt: 1_000, text: 'deep' },
      { kind: 'message', id: `${T}:message:m1`, seq: 2, role: 'assistant', text: 'hello' },
      { ...sent('wait'), id: 'ins-2', seq: 3 },
      { kind: 'message', id: `${T}:message:m1~ins-2`, seq: 4, role: 'assistant', text: ' world' },
      { kind: 'tool-group', id: `${T}:group:1`, seq: 5, children: [
        { kind: 'read-tool-call', id: `${T}:tool:c1`, seq: 5, toolCallId: 'c1', title: 'Read', status: 'done', outputText: 'drawn output' },
      ] },
      { kind: 'session-notice', id: `${T}:notice`, seq: 6, code: 'skill-unmounted', detail: 'x', effectiveValue: 'k' },
    ],
  } as unknown as TranscriptTurn;

  it('refers to what the agent numbered, cut where it was drawn cut, and keeps gugu\'s own whole', () => {
    const { items } = encodeJournalTurn(drawn, true);
    expect(items.map((element) => 'o' in element ? `o:${element.o.kind}` : [element.r, element.t, element.from, element.to, element.len].filter((one) => one !== undefined).join(' ')))
      .toEqual(['o:message', 'message:m1 thinking 4', 'message:m1 text 5', 'o:message', 'message:m1 text 5 11', `group:${T}:group:1`, 'o:session-notice']);
    expect(JSON.stringify(items)).not.toContain('drawn output');
    expect(JSON.stringify(items)).not.toContain('hello');
  });

  it('drawn from a transcript holding it all, reads as drawn; with no record, is all its own', () => {
    const rec = record([said('m1', 'deep', 'thinking'), said('m1', 'hello world'),
      { kind: 'read-tool-call', id: 'rec-4:tool:c1', seq: 9, toolCallId: 'c1', title: 'Read', status: 'done', outputText: 'drawn output' }]);
    const { turn, missing } = resolveJournalTurn(decodeJournalTurn(encodeJournalTurn(drawn, true))!, [rec], true, PLACE);
    expect(missing).toEqual([]);
    expect(words(turn)).toEqual(['look', 'deep', 'hello', 'wait', ' world', 'tool-group:', '[x]']);
    expect(encodeJournalTurn(drawn, false).items.every((element) => 'o' in element)).toBe(true);
  });

  it('what the transcript turned out not to hold, written again whole (the fill), reads as drawn', () => {
    // The transcript holds fewer of m1's words than were drawn (a cancel cut them), and not the call.
    const rec = record([said('m1', 'deep', 'thinking'), said('m1', 'hello')]);
    const first = resolveJournalTurn(decodeJournalTurn(encodeJournalTurn(drawn, true))!, [rec], true, PLACE);
    expect(first.missing).toEqual(['message:m1/text', 'tool:c1']);
    const filled = resolveJournalTurn(decodeJournalTurn(encodeJournalTurn(drawn, true, new Set(first.missing)))!, [rec], true, PLACE);
    expect(filled.missing).toEqual([]);
    expect(words(filled.turn)).toEqual(['look', 'deep', 'hello', 'wait', ' world', 'tool-group:', '[x]']);
    expect((filled.turn.items[5] as { children: TranscriptItem[] }).children.map((child) => (child as { outputText?: string }).outputText)).toEqual(['drawn output']);
  });

  // The record's copy of the messages sent: the one that opened the turn, and the one sent into it.
  const asked = (id: string, text: string) => ({ kind: 'message', id: `rec-4:message:${id}`, seq: 0, role: 'user', text });

  it('is settled once the record ended the turn too, with no turn after it', () => {
    const rec = { ...record([asked('u1', 'look'), said('m1', 'deep', 'thinking'), asked('u2', 'wait')]), endedAt: 2_000,
      outcome: { kind: 'cancelled' } } as TranscriptTurn;
    const journal = decodeJournalTurn(encodeJournalTurn(drawn, true))!;
    expect(foldJournal([rec], [journal], PLACE)[0]!.missing).toEqual(['message:m1/text', 'tool:c1']);
    const { outcome: _outcome, ...going } = rec;
    expect(foldJournal([going as TranscriptTurn], [journal], PLACE)[0]!.missing).toBeUndefined();
  });

  it('is not settled by the record ending the part before the message sent into it: that message is written as a turn of its own after', () => {
    const before = { ...record([asked('u1', 'look'), said('m1', 'deep', 'thinking')]), endedAt: 1_500, outcome: { kind: 'done' } } as TranscriptTurn;
    const journal = decodeJournalTurn(encodeJournalTurn(drawn, true))!;
    expect(foldJournal([before], [journal], PLACE)[0]).toMatchObject({ waiting: true });
    expect(foldJournal([before], [journal], PLACE)[0]!.missing).toBeUndefined();
    const after = { ...record([asked('u2', 'wait')]), id: 'rec-5', startedAt: 1_600, endedAt: 2_000, outcome: { kind: 'done' } } as TranscriptTurn;
    expect(foldJournal([before, after], [journal], PLACE)[0]!.missing).toEqual(['message:m1/text', 'tool:c1']);
  });
});
