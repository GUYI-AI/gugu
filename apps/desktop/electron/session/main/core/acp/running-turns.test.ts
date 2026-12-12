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
    current() { return { s: { sessionId: 's', lifecycle: 'working', providerId: 'codex' } }; }
    dispose() {}
  },
}));
vi.mock('@main/core/sessions/session-journal', () => ({
  journalLineId: (t: TranscriptTurn) => `${t.id}@${t.startedAt}`,
  keepRunningTurn: host.copy,
  journalCommittedTurn: host.commit,
}));
vi.mock('@main/core/sessions/host-session-feeds', () => ({
  onSessionLifeView(cb: typeof host.life) { host.life = cb; return () => {}; },
}));
vi.mock('@main/core/sessions/session-pending', () => ({ isLifeSession: () => true }));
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
    expect(host.copy).toHaveBeenCalledExactlyOnceWith('s', 'codex', { ...active('next', 20), id: 'new' });
    await watcher.committed({ ...end(active('next', 20)), source: 'replay' });
    expect(host.commit).toHaveBeenCalledTimes(1);
  } finally { watcher.dispose(); }
});
