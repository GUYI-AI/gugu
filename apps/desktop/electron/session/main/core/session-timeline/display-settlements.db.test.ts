import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { SessionTimeline } from '@gugu/session-core/session-record';
import { openDisplayStore } from './display-store';
import { openDisplayTimeline } from './display-timeline';
import { attachSessionDisplay, displayOlder, displaySnapshot, withDisplayPrefix } from './display-reader';
import { prepareSessionDisplay, type FoldRequest } from './fold';

const sessionId = 'normal-proof';
const toolCallId = 'toolu_ask1';
const start = Date.parse('2026-09-29T09:44:30.000Z');
const answeredAt = start + 400;
const questions = [{ question: 'Choose a group', header: 'Group', multiSelect: false,
  options: [{ label: 'A', description: 'First group' }, { label: 'B', description: 'Second group' }] }];
const line = (uuid: string, parentUuid: string | null, at: number, data: object) =>
  JSON.stringify({ sessionId: 'native', isSidechain: false, uuid, parentUuid,
    timestamp: new Date(at).toISOString(), ...data }) + '\n';
const prompt = (content: string) => ({ type: 'user', message: { role: 'user', content } });
const reply = (id: string, text: string) => ({ type: 'assistant', message: {
  id, role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn',
} });
const expected = { itemId: toolCallId, state: 'resolved', resolvedBy: null,
  resolvedAt: answeredAt, resultRecorded: true };

// The exact completed native/journal inputs used for the 12c613 archive comparison.
const native = line('prompt-0', null, start, prompt('First turn'))
  + line('ask-0', 'prompt-0', start + 20, { type: 'assistant', message: {
    id: 'ask-message', role: 'assistant', content: [{ type: 'tool_use', id: toolCallId,
      name: 'AskUserQuestion', input: { questions } }], stop_reason: 'tool_use',
  } })
  + line('result-0', 'ask-0', answeredAt, { type: 'user', message: { role: 'user', content: [{
    type: 'tool_result', tool_use_id: toolCallId,
    content: 'Your questions have been answered: "Choose a group"="A". You can now continue with these answers in mind.',
  }] }, toolUseResult: { questions, answers: { 'Choose a group': 'A' }, annotations: {} } })
  + line('reply-0', 'result-0', start + 500, reply('msg-0', 'First reply'))
  + line('prompt-1', 'reply-0', start + 1000, prompt('Next turn'))
  + line('reply-1', 'prompt-1', start + 1100, reply('msg-1', 'Next reply'));
const journal = JSON.stringify({ id: 'journal-only', at: start + 800,
  turn: { id: 'journal-only', seq: 0, initiator: 'user', startedAt: start + 800, outcome: { kind: 'done' },
    items: [{ id: 'journal-message', seq: 0, kind: 'message', role: 'user', text: 'Journal-only control' }] },
}) + '\n';
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function expectSnapshotAndSubscription(timeline: SessionTimeline): void {
  expect(timeline.getSnapshot().settlements).toContainEqual(expect.objectContaining(expected));
  let received: ReturnType<SessionTimeline['getAfter']> | undefined;
  const stop = timeline.subscribe({ epoch: 'before-reopen', seq: 0 }, value => { received = value; });
  stop();
  if (!received || received.ok) throw new Error('An old cursor must receive a reset snapshot');
  expect(received.snapshot.settlements).toContainEqual(expect.objectContaining(expected));
}

it.each(['normal reopen', 'source rebuild'])('retains native question settlements after %s', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-settlements-'));
  const recordPath = join(root, 'native.jsonl');
  const journalPath = join(root, `${sessionId}.jsonl`);
  const hostDatabase = join(root, 'host.db');
  const request: FoldRequest = { sessionId, userData: join(root, 'profile'), hostDatabase, worker: true,
    answerableQuestions: true,
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath },
    journal: { harness: 'gugu', providerSessionId: sessionId, roots: [root] } };
  try {
    await writeFile(recordPath, native);
    await writeFile(journalPath, journal);
    expect(digest(native)).toBe('968e49567fa694b11a97d36fb066b8b10e19c92ede6f4aff9a69e24c0174a3e5');
    expect(digest(journal)).toBe('881b5121b4063a9a525c63237dc4063a0a4c35c5b565f4a022ca104567d557f9');
    const host = new Database(hostDatabase);
    try { host.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)'); }
    finally { host.close(); }
    const sourceHashes = await Promise.all([recordPath, journalPath, hostDatabase].map(async file => digest(await readFile(file))));

    if (mode === 'normal reopen') await prepareSessionDisplay(request);
    await prepareSessionDisplay(request);
    const opened = await openDisplayTimeline(request);
    try {
      expectSnapshotAndSubscription(opened.timeline);
      const store = await openDisplayStore(request.userData, sessionId, { readonly: true });
      try {
        const { turns } = await store.readPage({ limit: 20 });
        const row = turns.find(one => one.turn.items.some(item => 'toolCallId' in item && item.toolCallId === toolCallId));
        expect(row?.turn.items).toContainEqual(expect.objectContaining({
          id: `${row?.turn.id}:tool:${toolCallId}`, toolCallId, status: 'done',
        }));
        expect(row?.settlements).toContainEqual(expect.objectContaining(expected));
      } finally { await store.close(); }
      const mixed = await opened.store.readPage({ limit: 20 });
      expect(mixed.turns.flatMap(one => one.turn.items)).toContainEqual(expect.objectContaining({ text: 'Journal-only control' }));
    } finally { await opened.close(); }
    expect(await Promise.all([recordPath, journalPath, hostDatabase].map(async file => digest(await readFile(file))))).toEqual(sourceHashes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('forgets pending settlement stamps when a cold fold drains the question out of its window', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-settlement-drain-'));
  const recordPath = join(root, 'native.jsonl');
  let complete = native;
  let parent = 'reply-1';
  for (let at = 2; at < 29; at++) {
    complete += line(`prompt-${at}`, parent, start + at * 1000, prompt(`Turn ${at}`))
      + line(`reply-${at}`, `prompt-${at}`, start + at * 1000 + 100, reply(`msg-${at}`, `Reply ${at}`));
    parent = `reply-${at}`;
  }
  try {
    await writeFile(recordPath, complete);
    const opened = await openDisplayTimeline({ sessionId, userData: join(root, 'profile'), worker: true,
      answerableQuestions: true,
      locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath } });
    try {
      const archive = await opened.timeline.archive?.();
      expect(archive).toBeTruthy();
      expect(archive?.settlements).toEqual([]);
      expect(archive?.settlementSeq).toEqual([]);
      expect(opened.timeline.getSnapshot().settlements).toEqual([]);
      const page = await opened.store.readPage({ limit: 1, beforeSeq: 1 });
      expect(page.turns).toHaveLength(1);
      expect(page.turns[0]?.settlements).toContainEqual(expect.objectContaining(expected));
    } finally { await opened.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('includes a historical question in initial and reconnect snapshots after reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-settlement-snapshot-'));
  const recordPath = join(root, 'native.jsonl');
  let complete = native;
  let parent = 'reply-1';
  for (let at = 2; at < 29; at++) {
    complete += line(`prompt-${at}`, parent, start + at * 1000, prompt(`Turn ${at}`))
      + line(`reply-${at}`, `prompt-${at}`, start + at * 1000 + 100, reply(`msg-${at}`, `Reply ${at}`));
    parent = `reply-${at}`;
  }
  const request: FoldRequest = { sessionId, userData: join(root, 'profile'), worker: true,
    answerableQuestions: true,
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath },
    journal: { harness: 'gugu', providerSessionId: sessionId, roots: [root] } };
  try {
    await writeFile(recordPath, complete);
    await writeFile(join(root, `${sessionId}.jsonl`), journal);
    await prepareSessionDisplay(request);
    const opened = await openDisplayTimeline(request);
    const detach = attachSessionDisplay(opened.timeline, opened.store);
    try {
      const snapshot = await displaySnapshot(opened.timeline);
      expect(snapshot.turns).toHaveLength(20);
      expect(snapshot.turns.flatMap(turn => turn.items)).not.toContainEqual(expect.objectContaining({ toolCallId }));
      expect(snapshot.settlements).toContainEqual(expect.objectContaining(expected));
      const reconnect = withDisplayPrefix(opened.timeline, opened.timeline.getAfter({ epoch: 'before-reopen', seq: 0 }));
      if (reconnect.ok) throw new Error('An old cursor must receive a reset snapshot');
      expect(reconnect.snapshot.settlements).toContainEqual(expect.objectContaining(expected));
      const older = await displayOlder(opened.timeline, { beforeTurnId: snapshot.turns[0]!.id, limit: 20 });
      expect(older.turns.flatMap(turn => turn.items)).toContainEqual(expect.objectContaining({ toolCallId, status: 'done' }));
      expect(Object.keys(older).sort()).toEqual(['epoch', 'hasOlder', 'turns']);
    } finally { await detach(); await opened.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps historical settlements in journal-reorder resets and excludes them after native replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-settlement-reset-'));
  const recordPath = join(root, 'native.jsonl');
  const journalPath = join(root, `${sessionId}.jsonl`);
  let complete = native;
  let parent = 'reply-1';
  for (let at = 2; at < 29; at++) {
    complete += line(`prompt-${at}`, parent, start + at * 1000, prompt(`Turn ${at}`))
      + line(`reply-${at}`, `prompt-${at}`, start + at * 1000 + 100, reply(`msg-${at}`, `Reply ${at}`));
    parent = `reply-${at}`;
  }
  const request: FoldRequest = { sessionId, userData: join(root, 'profile'), worker: true,
    answerableQuestions: true,
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath },
    journal: { harness: 'gugu', providerSessionId: sessionId, roots: [root] } };
  try {
    await writeFile(recordPath, complete);
    await writeFile(journalPath, journal);
    await prepareSessionDisplay(request);
    const opened = await openDisplayTimeline(request);
    const initial = await opened.store.head();
    const detach = attachSessionDisplay(opened.timeline, opened.store, { diskEpoch: initial!.epoch, refresh: opened.flush });
    const resets: Array<{ reason: string; settlements: ReturnType<SessionTimeline['getSnapshot']>['settlements'] }> = [];
    const stop = opened.timeline.subscribe(opened.timeline.getCursor(), result => {
      const update = withDisplayPrefix(opened.timeline, result);
      if (!update.ok) resets.push({ reason: update.reset, settlements: update.snapshot.settlements });
    });
    try {
      const late = JSON.parse(journal);
      late.id = late.turn.id = 'journal-earlier';
      late.at = late.turn.startedAt = start - 1000;
      late.turn.items[0].id = 'earlier-message';
      await appendFile(journalPath, JSON.stringify(late) + '\n');
      await opened.timeline.catchUp();
      await opened.flush();
      expect(resets.length).toBeGreaterThan(0);
      for (const reset of resets) expect(reset.settlements).toContainEqual(expect.objectContaining(expected));
      resets.length = 0;
      const replacement = join(root, 'replacement.jsonl');
      await writeFile(replacement, line('replacement-prompt', null, start, prompt('Replacement'))
        + line('replacement-reply', 'replacement-prompt', start + 100, reply('replacement-msg', 'Replacement reply')));
      await rename(replacement, recordPath);
      await opened.timeline.catchUp();
      await opened.flush();
      expect(resets.some(reset => reset.reason === 'source_replaced')).toBe(true);
      for (const reset of resets) expect(reset.settlements).not.toContainEqual(expect.objectContaining({ itemId: toolCallId }));
      expect((await displaySnapshot(opened.timeline)).settlements).not.toContainEqual(expect.objectContaining({ itemId: toolCallId }));
    } finally { stop(); await detach(); await opened.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
