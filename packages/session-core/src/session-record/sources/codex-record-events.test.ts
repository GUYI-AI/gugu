import { appendFile, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awaitFact, awaitPending } from '../../../../../tests/support/awaitFact';
import { SessionRecordNotFoundError } from './shared';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { CodexRecordEvents } from './codex-record-events';
import { createCodexJsonlSource } from './codex-jsonl';
import { createGuguJournalSource } from './gugu-journal';
import { createSessionTimeline } from '../timeline';
import { HOST_PROMPT_HASH, sentPromptDigest } from '../../acp/native-prompt';
import type { WatchEvent } from '../../services/fs-watch/api';

/** `enabled: false` holds back what the OS reports; `watches` keeps each directory watch's own delivery for a case to drive. */
const directoryDelivery = vi.hoisted(() => ({
  enabled: true,
  watches: [] as Array<{ root: string; deliver: (events: WatchEvent[]) => void; onError: (context: string, error: unknown) => void }>,
}));
vi.mock('../../services/fs-watch/impl/directory-watch', async (load) => {
  const { DirectoryWatch } = await load<typeof import('../../services/fs-watch/impl/directory-watch')>();
  return {
    DirectoryWatch: class extends DirectoryWatch {
      constructor(...[root, deliver, resync, onError]: ConstructorParameters<typeof DirectoryWatch>) {
        super(root, events => { if (directoryDelivery.enabled) deliver(events); },
          () => { if (directoryDelivery.enabled) resync(); }, onError);
        directoryDelivery.watches.push({ root, deliver, onError });
      }
    },
  };
});

const THREAD = '01a20e21-ffaf-7ff0-ac0b-9cda461fa5b3';
const line = (type: string, payload: object) => JSON.stringify({ type, payload }) + '\n';
const meta = line('session_meta', { id: THREAD });
const message = (role: 'user' | 'assistant', text: string, id?: string) => line('response_item', {
  type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }], ...(id ? { id } : {}),
});
const completed = (type: 'UserMessage' | 'AgentMessage', id: string) => line('event_msg', { type: 'item_completed', item: { type, id } });
/** Codex's ids for a turn's messages: the person's, and each reply's, as the app-server gives them live too. */
const promptId = (turn: string) => `user-${turn}`;
const replyId = (turn: string, index: number) => `msg-${turn}-${index}`;
/**
 * A turn as Codex 0.172.0 writes it: the prompt, then its `UserMessage` item; each reply's `AgentMessage` item, then
 * the reply under the same id.
 */
const turnLines = (id: string, prompt: string, ...replies: string[]) => line('event_msg', { type: 'task_started', turn_id: id })
  + message('user', prompt) + completed('UserMessage', promptId(id))
  + replies.map((reply, index) => completed('AgentMessage', replyId(id, index)) + message('assistant', reply, replyId(id, index))).join('')
  + line('event_msg', { type: 'task_complete', turn_id: id });
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers(); directoryDelivery.enabled = true; directoryDelivery.watches.length = 0;
  while (cleanups.length) await cleanups.pop()!();
});
async function setup(missing = false) {
  // The watch service names folders by their real path (`/var` is `/private/var` on macOS), as the watches here are counted.
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'codex-record-events-')));
  cleanups.push(() => rm(temp, { recursive: true, force: true }));
  const root = missing ? join(temp, 'agent', 'sessions') : temp;
  const file = join(root, '2026', '11', '24', `rollout-${THREAD}.jsonl`);
  const locator = { harness: 'codex' as const, providerSessionId: THREAD, roots: [root] };
  const create = async (data = meta) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, data); };
  return { root, file, locator, create };
}

/**
 * The runtime's turn in progress, as its host syncs it into the timeline: named when it opened (`cell.ts`
 * `newTurnReference`), its prompt with the receipt of the text sent and the id Codex accepted it under, its replies
 * under the ids Codex streams them with. `native`: the record turn it is (`turnLines`).
 */
const live = (id: string, native: string, prompt: string, startedAt: number, ...replies: string[]): TranscriptTurn => ({
  id, referenceId: `source:${native}`, seq: 0, initiator: 'user', startedAt,
  items: [
    { kind: 'message', id: `client-${native}`, seq: 0, role: 'user', text: prompt,
      _meta: { [HOST_PROMPT_HASH]: sentPromptDigest([{ type: 'text', text: prompt }]), guguClientMessageId: `client-${native}`, guguNativeMessageId: promptId(native) } },
    ...replies.map((text, index) => ({ kind: 'message' as const, id: `${id}:message:${replyId(native, index)}`, seq: index + 1, role: 'assistant' as const, text })),
  ],
} as TranscriptTurn);
const texts = (turns: readonly TranscriptTurn[]) => turns.map(turn => turn.items.flatMap(item => item.kind === 'message' ? [item.text] : []));

/**
 * A timeline of a session whose record is not written yet, with every state it publishes. `commit`: its host writes a
 * turn its runtime ended to the journal, as it drew it (`session-journal.ts`).
 */
async function awaitingTimeline(s: Awaited<ReturnType<typeof setup>>, sessionId: string, journaled = false) {
  const onError = vi.fn();
  const journalRoot = await mkdtemp(join(tmpdir(), 'codex-record-events-journal-'));
  cleanups.push(() => rm(journalRoot, { recursive: true, force: true }));
  const journalFile = join(journalRoot, `${sessionId}.jsonl`);
  await writeFile(journalFile, '');
  const commit = (turn: TranscriptTurn) => appendFile(journalFile, JSON.stringify({ id: `${turn.id}@${turn.startedAt ?? 0}`, at: turn.startedAt ?? 0,
    turn: { ...turn, outcome: { kind: 'done' }, endedAt: (turn.startedAt ?? 0) + 1 }, recorded: true }) + '\n');
  const journal = createGuguJournalSource({ harness: 'gugu', providerSessionId: sessionId, roots: [journalRoot] });
  const timeline = await createSessionTimeline(createCodexJsonlSource(s.locator), { sessionId, onError, ...(journaled ? { journal } : {}) });
  cleanups.push(() => timeline.dispose());
  const published: string[][][] = [];
  cleanups.push(timeline.subscribe((await timeline.getSnapshot()).cursor, async () => published.push(texts((await timeline.getSnapshot()).turns))));
  const shows = (step: string, expected: string[][]) => awaitFact(step, async () =>
    JSON.stringify(texts((await timeline.getSnapshot()).turns)) === JSON.stringify(expected) ? true : undefined);
  const ended = (step: string, count: number) => awaitFact(step, async () =>
    (await timeline.getSnapshot()).turns.filter(turn => turn.outcome?.kind === 'done').length === count ? true : undefined);
  return { timeline, published, shows, ended, commit, onError };
}

describe('a Codex record not written yet', () => {
  // @@@codex-shared-watches: macOS fails every folder watch in the process past 4096 folders in its FSEvents stream.
  it('tells the records watching a folder when its watch fails', async () => {
    const { root, locator, create } = await setup();
    await create();
    const warn = vi.fn();
    const driver = new CodexRecordEvents(locator, vi.fn(), warn);
    cleanups.push(() => driver.stop());
    await driver.ready();
    const watched = directoryDelivery.watches.find(watch => watch.root === root)!;
    watched.onError('reattach ' + root, new Error('EMFILE: too many open files, watch'));
    expect(warn).toHaveBeenCalledWith('Codex record folder watch failed',
      { context: 'reattach ' + root, error: 'Error: EMFILE: too many open files, watch' });
  });

  it('watches each folder once however many records follow it', async () => {
    const { root, locator, create } = await setup();
    await create();
    const records = (count: number) => Array.from({ length: count }, (_, index) => {
      const driver = new CodexRecordEvents({ ...locator, providerSessionId: THREAD.slice(0, -4) + String(index).padStart(4, '0') }, vi.fn(), vi.fn());
      cleanups.push(() => driver.stop());
      return driver;
    });
    for (const driver of records(1)) await driver.ready();
    const one = directoryDelivery.watches.length;
    expect(one).toBeGreaterThan(0);
    await Promise.all(records(50).map(driver => driver.ready()));
    expect(directoryDelivery.watches.length).toBe(one);
    expect(new Set(directoryDelivery.watches.map(watch => watch.root)).size).toBe(one);
    expect(directoryDelivery.watches.every(watch => watch.root.startsWith(dirname(root)))).toBe(true);
  });

  it('watches a day created while its parent subscription is starting, without a parent event', async () => {
    const { file, locator } = await setup();
    const month = dirname(dirname(file));
    const day = join(month, '23'); // First of the three UTC days around THREAD (November 24).
    const rollout = join(day, `rollout-${THREAD}.jsonl`);
    await mkdir(month, { recursive: true });
    const watches = new Map<string, (events?: readonly WatchEvent[]) => void>();
    const read = Promise.withResolvers<string>();
    const driver = new CodexRecordEvents(locator, read.reject, vi.fn(), (path, changed) => ({
      async ready() {
        if (path === month) await mkdir(day);
        watches.set(path, changed);
      },
      async dispose() { watches.delete(path); },
    }));
    cleanups.push(() => driver.stop());
    await driver.ready();
    expect(watches.has(day)).toBe(true);

    const consume = vi.fn(async () => { read.resolve(await readFile(rollout, 'utf8')); });
    driver.activate(consume);
    await writeFile(rollout, meta);
    watches.get(day)!([{ kind: 'create', path: rollout }]);
    expect(await awaitPending('the day watch reports the first rollout', read.promise)).toBe(meta);
    expect(consume).toHaveBeenCalledExactlyOnceWith(true);
    driver.stop();
    expect(watches.size).toBe(0);
  });

  it('disposes the in-flight watch if stopped while descending from a new ancestor', async () => {
    const { file, locator } = await setup();
    const month = dirname(dirname(file));
    const day = join(month, '23');
    await mkdir(month, { recursive: true });
    const active = new Set<string>();
    const driver = new CodexRecordEvents(locator, vi.fn(), vi.fn(), path => ({
      async ready() {
        active.add(path);
        if (path === month) await mkdir(day);
        if (path === day) driver.stop();
      },
      async dispose() { active.delete(path); },
    }));
    await driver.ready();
    expect(active.size).toBe(0);
  });

  it('opens its timeline with no entries, and reads the record when a directory notification says it is there', async () => {
    // The case sends the notification itself. A real one can be lost on macOS under load: node's directory watches
    // share one FSEvents stream that is rebuilt whenever a watch is added, which happens here right as the record's
    // directories appear; the case then waited for it forever (mac1, 12-01). The watches themselves stay real.
    directoryDelivery.enabled = false;
    const s = await setup(true);
    const poll = vi.spyOn(globalThis, 'setInterval');
    cleanups.push(() => poll.mockRestore());
    const { shows } = await awaitingTimeline(s, 'codex-awaited');
    await s.create(meta + turnLines('turn', 'Say hello.', '文件事件'));
    // What each watched directory on the way to the record reports: its new child (DirectoryWatch's `create`).
    let notified = 0;
    for (const { root, deliver } of directoryDelivery.watches) {
      const below = relative(root, s.file);
      if (!below || below.startsWith('..')) continue;
      deliver([{ kind: 'create', path: join(root, below.split(sep)[0]!) }]);
      notified += 1;
    }
    expect(notified).toBeGreaterThan(0);
    await shows('the record read after its file was created', [['Say hello.', '文件事件']]);
    // No polling loop: a missing record has only bounded startup checks.
    expect(poll.mock.calls.filter(([, ms]) => ms !== 60_000)).toEqual([]);
  });

  it('reads the first rollout without a directory notification or a later runtime update', { timeout: 30_000 }, async ({ signal }) => {
    directoryDelivery.enabled = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = await setup(true);
    const { timeline, published, onError } = await awaitingTimeline(s, 'codex-quiet-first');
    const first = await timeline.getSnapshot();
    expect(first.turns).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    await s.create(meta + turnLines('turn', 'Say hello.', 'Hello.'));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
    const expected = [['Say hello.', 'Hello.']];
    await awaitFact('first rollout delivered after startup', () => {
      signal.throwIfAborted();
      return published.length || undefined;
    });
    expect(texts((await timeline.getSnapshot()).turns)).toEqual(expected);
    expect(published).toContainEqual(expected);
    expect((await timeline.getSnapshot()).cursor.epoch).toBe(first.cursor.epoch);
    expect(onError).not.toHaveBeenCalled();
  });

  it.for([true, false])('recovers an off-date rollout after a missed event (hint day watched: %s)',
    { timeout: 30_000 }, async (hintWatched, { signal }) => {
      directoryDelivery.enabled = false;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 30, 12));
      const s = await setup();
      if (hintWatched) await mkdir(dirname(s.file), { recursive: true });
      const { timeline, published, onError } = await awaitingTimeline(s, 'codex-off-date');
      expect(directoryDelivery.watches.some(w => w.root === dirname(s.file))).toBe(hintWatched);
      expect((await timeline.getSnapshot()).turns).toEqual([]);
      // A resumed thread's first visible segment can fall outside the UUID and today's hint windows.
      const day = join(s.root, '2026', '11', '27');
      await mkdir(day, { recursive: true });
      await writeFile(join(day, `rollout-${THREAD}.jsonl`), meta + turnLines('turn', 'Hello?', 'Here.'));
      await vi.advanceTimersByTimeAsync(4_000);
      vi.useRealTimers();
      await awaitFact('off-date rollout delivered by a startup check', () => {
        signal.throwIfAborted();
        return published.length || undefined;
      });
      expect(texts((await timeline.getSnapshot()).turns)).toEqual([['Hello?', 'Here.']]);
      expect(onError).not.toHaveBeenCalled();
    });

  it('locates a rollout created after its hinted day was checked but before the last probe drains',
    { timeout: 30_000 }, async () => {
      const { locator, file } = await setup();
      const month = dirname(dirname(file));
      const day = join(month, '23');
      const rollout = join(day, `rollout-${THREAD}.jsonl`);
      await mkdir(month, { recursive: true });
      const read = Promise.withResolvers<string>();
      const watched = new Set<string>();
      const driver = new CodexRecordEvents(locator, read.reject, vi.fn(), path => ({
        async ready() {
          watched.add(path);
          // The 23rd was still missing when checked. It appears while installing the 24th's watch.
          if (path === dirname(file)) { await mkdir(day); await writeFile(rollout, meta); }
        },
        async dispose() { watched.delete(path); },
      }));
      cleanups.push(() => driver.stop());
      await driver.ready();
      driver.activate(async () => { read.resolve(await readFile(rollout, 'utf8')); });
      await mkdir(dirname(file));
      driver.checkFirstRollout();
      expect(await read.promise).toBe(meta);
      expect(watched.has(day)).toBe(false);
    });

  it('stops checking for a missing rollout after startup or disposal', { timeout: 30_000 }, async () => {
    directoryDelivery.enabled = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = await setup(true);
    const { timeline, published } = await awaitingTimeline(s, 'codex-no-record');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(published).toEqual([]);
    timeline.dispose();
    const next = await awaitingTimeline(s, 'codex-disposed');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    next.timeline.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the runtime turn at once and the journaled turn in its place, with every directory notification lost', async () => {
    directoryDelivery.enabled = false;
    const s = await setup();
    const { timeline, published, ended, commit, onError } = await awaitingTimeline(s, 'codex-live-first', true);
    expect((await timeline.getSnapshot()).turns).toEqual([]);

    timeline.syncActiveTurn(live('S:turn:1', 'turn', 'Reply in two parts.', 1));
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['Reply in two parts.']]);

    await s.create(meta + turnLines('turn', 'Reply in two parts.', 'First part.', 'Second part.'));
    const whole = live('S:turn:1', 'turn', 'Reply in two parts.', 1, 'First part.', 'Second part.');
    timeline.syncActiveTurn(whole);
    await commit(whole);
    timeline.syncActiveTurn(null);
    await ended('the turn as its host journaled it', 1);
    // One turn, under the name the runtime gave it: the record's copy of it is not drawn beside it.
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['Reply in two parts.', 'First part.', 'Second part.']]);
    expect((await timeline.getSnapshot()).turns[0]).toMatchObject({ id: 'S:turn:1', outcome: { kind: 'done' } });
    // Never no turn and never two: the runtime's turn stayed until the journal held it.
    expect(published.length).toBeGreaterThan(0);
    expect(published.filter(state => state.length !== 1)).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps the ended runtime turn while its journal line is not written, and for as long', async () => {
    directoryDelivery.enabled = false;
    const s = await setup();
    const { timeline, published, ended, commit } = await awaitingTimeline(s, 'codex-end-first', true);
    const first = live('S:turn:1', 'turn', 'Reply.', 1, 'Done.');
    timeline.syncActiveTurn(first);
    timeline.syncActiveTurn(null);
    // Read to now, and neither the record nor the journal has it: the turn the person saw stays.
    await timeline.catchUp();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['Reply.', 'Done.']]);
    expect((await timeline.getSnapshot()).turns[0]!.outcome).toBeUndefined();

    // The record's copy alone changes nothing: the turn is the one its host drew.
    await s.create(meta + turnLines('turn', 'Reply.', 'Done.'));
    await timeline.catchUp();
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['Reply.', 'Done.']]);
    await commit(first);
    timeline.syncActiveTurn(live('S:turn:2', 'next', 'Next.', 2));
    await ended('the first turn from the journal', 1);
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['Reply.', 'Done.'], ['Next.']]);
    expect((await timeline.getSnapshot()).turns[0]).toMatchObject({ id: 'S:turn:1', outcome: { kind: 'done' } });
    expect(published.filter(state => state.length === 0)).toEqual([]);
  });

  it('keeps both of two turns opened by the same words', async () => {
    directoryDelivery.enabled = false;
    const s = await setup();
    const { timeline, ended, commit } = await awaitingTimeline(s, 'codex-same-words', true);
    const a = live('S:turn:A', 'a', 'continue', 1, 'one');
    timeline.syncActiveTurn(a);
    await s.create(meta + turnLines('a', 'continue', 'one'));
    await commit(a);
    timeline.syncActiveTurn(null);
    await ended('the first turn journaled', 1);
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['continue', 'one']]);
    timeline.syncActiveTurn(live('S:turn:B', 'b', 'continue', 2));
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['continue', 'one'], ['continue']]);
    await appendFile(s.file, turnLines('b', 'continue', 'two'));
    const b = live('S:turn:B', 'b', 'continue', 2, 'two');
    timeline.syncActiveTurn(b);
    await commit(b);
    timeline.syncActiveTurn(null);
    await ended('both turns journaled', 2);
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['continue', 'one'], ['continue', 'two']]);
  });

  it('keeps the first of two turns opened by the same words when the second starts before the first was read', async () => {
    directoryDelivery.enabled = false;
    const s = await setup();
    const { timeline, shows, ended, commit } = await awaitingTimeline(s, 'codex-same-words-queued', true);
    // Each record line carries its agent's clock, as a real rollout does.
    const stamped = (lines: string, at: number) => lines.trimEnd().split('\n')
      .map(one => JSON.stringify({ timestamp: new Date(at).toISOString(), ...JSON.parse(one) }) + '\n').join('');
    const T = Date.UTC(2026, 10, 24, 12, 0, 0);
    timeline.syncActiveTurn(live('S:turn:A', 'a', 'continue', T));
    await s.create(meta + stamped(turnLines('a', 'continue', 'one'), T + 200));
    await commit(live('S:turn:A', 'a', 'continue', T, 'one'));
    timeline.syncActiveTurn(live('S:turn:B', 'b', 'continue', T + 9_000));
    // The journal, read only now, has the first turn whole; the second is the runtime's.
    await shows('the first turn journaled beside the running second', [['continue', 'one'], ['continue']]);
    await appendFile(s.file, stamped(turnLines('b', 'continue', 'two'), T + 9_300));
    const b = live('S:turn:B', 'b', 'continue', T + 9_000, 'two');
    timeline.syncActiveTurn(b);
    await commit(b);
    timeline.syncActiveTurn(null);
    await ended('both turns journaled', 2);
    expect(texts((await timeline.getSnapshot()).turns)).toEqual([['continue', 'one'], ['continue', 'two']]);
  });

  it('goes on awaiting a file whose first line is still being written', async () => {
    directoryDelivery.enabled = false;
    const s = await setup();
    await s.create(meta.slice(0, 20));
    const { timeline, shows, onError } = await awaitingTimeline(s, 'codex-partial-first-line');
    expect((await timeline.getSnapshot()).turns).toEqual([]);
    await timeline.catchUp();
    expect((await timeline.getSnapshot()).turns).toEqual([]);
    await appendFile(s.file, meta.slice(20) + turnLines('turn', 'Say hello.', 'Hello.'));
    await timeline.catchUp();
    await shows('the record read once its first line was whole', [['Say hello.', 'Hello.']]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('fails a read that resumes a record which is gone', async () => {
    const s = await setup();
    const source = createCodexJsonlSource(s.locator);
    cleanups.push(() => source.stop());
    await expect(source.start({ onEntries: () => {}, onReset: () => {} }, { data: {}, fingerprint: 'codex:gone' }))
      .rejects.toBeInstanceOf(SessionRecordNotFoundError);
  });

  it('keeps both rollout appends in the timeline while Codex holds the file open', async () => {
    // macOS may defer directory events until an existing file's writer closes it. Keep the real file watcher
    // and hold back directory delivery so the case checks that precise condition on every OS.
    directoryDelivery.enabled = false;
    const s = await setup();
    await s.create();
    const writer = await open(s.file, 'a');
    cleanups.push(() => writer.close());

    const timeline = await createSessionTimeline(createCodexJsonlSource(s.locator), { sessionId: 'codex-held-open' });
    cleanups.push(() => timeline.dispose());
    const write = line;
    const messages = async () => (await timeline.getSnapshot()).turns.flatMap(turn => turn.items)
      .flatMap(item => item.kind === 'message' ? [item.text] : []);
    const waitForUpdate = (step: string, ready: () => Promise<boolean>) => awaitPending(step, timeline.getSnapshot().then(({ cursor }) => new Promise<void>(resolve => {
      const stop = timeline.subscribe(cursor, () => {
        void ready().then((done) => { if (done) { stop(); resolve(); } });
      });
      cleanups.push(stop);
    })));

    expect((await messages())).toEqual([]);
    const first = waitForUpdate('first append delivered to the timeline with the writer open', async () => (await messages()).includes('First part.'));
    await writer.write(write('event_msg', { type: 'task_started', turn_id: 'turn' })
      + message('user', 'Reply in two parts.') + message('assistant', 'First part.'));
    await first;
    expect((await messages())).toEqual(['Reply in two parts.', 'First part.']);

    const second = waitForUpdate('second append and completion delivered with the writer open',
      async () => (await timeline.getSnapshot()).turns.at(-1)?.outcome?.kind === 'done');
    await writer.write(message('assistant', 'Second part.') + write('event_msg', { type: 'task_complete', turn_id: 'turn' }));
    await second;
    expect((await messages())).toEqual(['Reply in two parts.', 'First part.', 'Second part.']);

    // Returning to the view starts a new subscription without a cursor from this timeline.
    const returned = vi.fn();
    const stop = timeline.subscribe({ epoch: 'reopened-view', seq: 0 }, returned);
    cleanups.push(stop);
    // A reset's snapshot is read from the store: it is delivered once read.
    await vi.waitFor(() => expect(returned).toHaveBeenCalledWith(expect.objectContaining({
      snapshot: expect.objectContaining({
        turns: [expect.objectContaining({ items: expect.arrayContaining([
          expect.objectContaining({ role: 'user', text: 'Reply in two parts.' }),
          expect.objectContaining({ role: 'assistant', text: 'First part.' }),
          expect.objectContaining({ role: 'assistant', text: 'Second part.' }),
        ]), outcome: expect.objectContaining({ kind: 'done' }) })],
      }),
    })));
  });
});
