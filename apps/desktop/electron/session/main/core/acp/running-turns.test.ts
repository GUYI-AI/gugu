import { afterEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { LifeView } from '@shared/core/sessions/session-life';

const host = vi.hoisted(() => ({
  copy: vi.fn(async (_id: string, _provider: string, _turn: TranscriptTurn) => {}),
  commit: vi.fn(async (_event: { turn: TranscriptTurn }) => {}),
  update: (_turn: TranscriptTurn) => {},
  life: (_view: LifeView) => {},
  read: vi.fn(() => ({ pending: { items: [] } })),
}));

vi.mock('@gugu/session-wire', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@gugu/session-wire')>()),
  ReplicaState: class {
    ready = Promise.resolve();
    constructor(list: boolean, options: { onChange(turn: TranscriptTurn): void }) {
      if (!list) host.update = options.onChange;
    }
    current() { return { s: { sessionId: 's', lifecycle: 'working', providerId: 'codex', providerSessionId: 'T' } }; }
    dispose() {}
  },
}));
vi.mock('@main/core/sessions/session-journal', () => ({
  journalLineId: (t: TranscriptTurn) => `${t.id}@${t.startedAt}`,
  keepRunningTurn: host.copy,
  recordSource: (provider: string, providerSessionId?: string) => providerSessionId ? { harness: provider, providerSessionId } : null,
  journalCommittedTurn: host.commit,
}));
vi.mock('@main/core/sessions/host-session-feeds', () => ({
  onSessionLifeView(cb: typeof host.life) { host.life = cb; return () => {}; },
}));
vi.mock('@main/core/sessions/session-pending', () => ({ isLifeSession: () => true }));
vi.mock('@main/core/sessions/session-row-readers', () => ({ sessionRuntime: () => 'acp' }));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({ read: host.read }) }));
vi.mock('@main/core/sessions/native-prompt-receipts', () => ({ keepNativePromptReceipts: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

import { watchRunningTurns } from './running-turns';

const watch = () => watchRunningTurns({
  sessions: { state: () => true }, session: { state: () => false },
} as unknown as Parameters<typeof watchRunningTurns>[0]);
const active = (text: string, startedAt = 10): TranscriptTurn => ({
  id: 't', seq: 0, initiator: 'user', startedAt, items: [{ kind: 'message', role: 'assistant', id: 'm', seq: 1, text }],
});
const end = (turn: TranscriptTurn) => ({
  sessionId: 's', source: 'live', turn: { ...turn, endedAt: 100, outcome: { kind: 'done' as const } },
});

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('draws a copy and a separate IPC commit from the same items, until a cut or the contents change', async () => {
  vi.useFakeTimers();
  const watcher = await watch();
  try {
    host.update(active('first'));
    host.life({ sessionId: 's', pending: { items: [{ seq: 1, messageId: 'i', text: 'insert' }] } } as unknown as LifeView);
    host.update(active('first second'));
    await vi.advanceTimersByTimeAsync(1000);
    const before = host.copy.mock.calls[0]![2];
    expect(before.items.map(item => item.id)).toEqual(['m', 'i', 'm~i']);
    host.update(active('first third!'));
    await vi.advanceTimersByTimeAsync(1000);
    const changed = host.copy.mock.calls[1]![2];
    expect(changed.items.at(-1)).toMatchObject({ text: ' third!' });
    host.life({ sessionId: 's', pending: { items: [{ seq: 2, messageId: 'j', text: 'again' }] } } as unknown as LifeView);
    host.update(active('first third!'));
    await vi.advanceTimersByTimeAsync(1000);
    const last = host.copy.mock.calls[2]![2];
    expect(last.items.at(-1)?.id).toBe('j');
    await watcher.committed(end(active('first third!')));
    const committed = host.commit.mock.calls[0]![0].turn;
    expect(committed.items).toBe(last.items);
    expect(committed.outcome?.kind).toBe('done');
    expect(host.read).not.toHaveBeenCalled();
  } finally { watcher.dispose(); }
});

it('does not cancel the next copy when a previous turn commits late or its stream sends a stale frame', async () => {
  vi.useFakeTimers();
  const watcher = await watch();
  try {
    host.update({ ...active('next', 20), id: 'new' });
    await watcher.committed({ ...end(active('previous')), source: 'revision' });
    host.update(active('late'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.copy).toHaveBeenCalledExactlyOnceWith('s', { harness: 'codex', providerSessionId: 'T' }, { ...active('next', 20), id: 'new' });
    await watcher.committed({ ...end(active('next', 20)), source: 'replay' });
    expect(host.commit).toHaveBeenCalledTimes(1);
  } finally { watcher.dispose(); }
});

it('copies only a changed placement while the agent is quiet, without reviving the copy on commit', async () => {
  vi.useFakeTimers();
  const watcher = await watch();
  const turn = (text: string) => ({ ...active(text, 200), id: 'silent' });
  const edit = (text: string, waits = false) => host.life({ sessionId: 's', pending: { items: [
    { seq: 10, messageId: 'steer', state: 'queued', text, waits },
  ] } } as unknown as LifeView);
  try {
    host.update(turn('before'));
    edit('old');
    host.update(turn('before after'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.copy).toHaveBeenCalledTimes(1);
    expect(host.copy.mock.calls[0]![2].items[1]).toMatchObject({ id: 'steer', text: 'old' });

    edit('one');
    await vi.advanceTimersByTimeAsync(600);
    edit('new');
    await vi.advanceTimersByTimeAsync(400);
    expect(host.copy).toHaveBeenCalledTimes(2);
    expect(host.copy.mock.calls[1]![2].items).toMatchObject([
      { text: 'before' }, { id: 'steer', text: 'new' }, { text: ' after' },
    ]);
    edit('new');
    edit('tmp');
    edit('new');
    await watcher.committed({ ...end(active('older')), source: 'revision' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(host.copy).toHaveBeenCalledTimes(2);

    edit('new', true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.copy).toHaveBeenCalledTimes(3);
    expect(host.copy.mock.calls[2]![2].items).toEqual(turn('before after').items);
    edit('new');
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.copy).toHaveBeenCalledTimes(4);
    edit('last');
    await watcher.committed(end(turn('before after')));
    await vi.advanceTimersByTimeAsync(2000);
    expect(host.copy).toHaveBeenCalledTimes(4);
    expect(host.commit.mock.calls.at(-1)![0].turn.items.at(-1)).toMatchObject({ id: 'steer', text: 'last' });
  } finally { watcher.dispose(); }
});

it('queues a change back to the original text even if the intervening write is still in flight', async () => {
  vi.useFakeTimers();
  const watcher = await watch();
  const blocked = Promise.withResolvers<void>();
  const edit = (text: string) => host.life({ sessionId: 's', pending: { items: [
    { seq: 11, messageId: 'change', state: 'queued', text },
  ] } } as unknown as LifeView);
  try {
    host.update({ ...active('answer'), id: 'slow' });
    edit('first');
    await vi.advanceTimersByTimeAsync(1000);
    host.copy.mockImplementationOnce(() => blocked.promise);
    edit('other');
    await vi.advanceTimersByTimeAsync(1000);
    edit('first');
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.copy.mock.calls.map(([, , turn]) => turn.items.at(-1))).toMatchObject([
      { text: 'first' }, { text: 'other' }, { text: 'first' },
    ]);
  } finally { blocked.resolve(); watcher.dispose(); }
});
