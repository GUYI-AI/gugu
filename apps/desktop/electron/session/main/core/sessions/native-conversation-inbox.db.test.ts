import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
const mock = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mock.db) throw new Error('Missing fixture'); return mock.db; } }));
import { pendingNativeConversationInbox, publishNativeConversationInbox, queueNativeConversationInbox, startNativeConversationInboxHost } from './native-conversation-inbox';
let fixture: Awaited<ReturnType<typeof openFixture>>;
let host: ReturnType<typeof startNativeConversationInboxHost> | undefined;
beforeEach(async () => {
  fixture = await openFixture('empty'); mock.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES('p','Fixture','/fixture'); INSERT INTO sessions(id,project_id) VALUES('s','p'),('second','p')");
});
afterEach(() => { host?.dispose(); host = undefined; fixture.close(); mock.db = undefined; });

it('does not create DMs or refresh conversation time at startup, even with historical native activity', async () => {
  fixture.sqlite.prepare('INSERT INTO kv(key,value,updated_at) VALUES(?,?,?)').run('native-conversation-activity:s', JSON.stringify({ text: 'Old personal reply', at: '2026-10-29T11:00:00Z', turnSeq: 0 }), 123);
  const open = vi.fn(async () => 'dm');
  host = startNativeConversationInboxHost({ open, failed: error => { throw error; } });
  await host.flush();
  expect(open).not.toHaveBeenCalled();
  expect(fixture.sqlite.prepare('SELECT updated_at FROM kv WHERE key = ?').get('native-conversation-activity:s')).toEqual({ updated_at: 123 });
});

it('opens one canonical address for an actual exchange and does not reopen it for later turns', async () => {
  queueNativeConversationInbox('s', fixture.db);
  const open = vi.fn(async () => 'dm');
  host = startNativeConversationInboxHost({ open, failed: error => { throw error; } });
  await host.flush();
  expect(open).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', projectId: 'p' });
  expect(pendingNativeConversationInbox()).toEqual([]);
  expect(queueNativeConversationInbox('s', fixture.db)).toBe(false);
  publishNativeConversationInbox(); await host.flush();
  expect(open).toHaveBeenCalledTimes(1);
});

it('retains a failed explicit request and resumes it after restart without deriving new ones from history', async () => {
  queueNativeConversationInbox('s', fixture.db);
  const failed = vi.fn();
  host = startNativeConversationInboxHost({ open: async () => { throw new Error('offline'); }, failed });
  await host.flush(); await host.flush();
  expect(pendingNativeConversationInbox()).toEqual([{ sessionId: 's', projectId: 'p' }]);
  expect(failed).toHaveBeenCalledTimes(1);
  host.dispose();
  const open = vi.fn(async () => 'dm');
  host = startNativeConversationInboxHost({ open, failed });
  await host.flush();
  expect(open).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', projectId: 'p' });
  expect(pendingNativeConversationInbox()).toEqual([]);
});

it('picks up a second personal conversation queued while the first address is opening', async () => {
  queueNativeConversationInbox('s', fixture.db);
  let release!: (value: string) => void;
  const open = vi.fn(({ sessionId }: { sessionId: string }) => sessionId === 's' ? new Promise<string>(resolve => { release = resolve; }) : Promise.resolve('dm-second'));
  host = startNativeConversationInboxHost({ open, failed: error => { throw error; } });
  queueNativeConversationInbox('second', fixture.db); publishNativeConversationInbox();
  release('dm'); await host.flush();
  expect(open.mock.calls.map(([target]) => target.sessionId)).toEqual(['s', 'second']);
  expect(pendingNativeConversationInbox()).toEqual([]);
});

it('does not recreate an agent address for a task deleted before its pending request could run', async () => {
  queueNativeConversationInbox('s', fixture.db);
  fixture.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run('s');
  const open = vi.fn(async () => 'dm');
  host = startNativeConversationInboxHost({ open, failed: error => { throw error; } });
  await host.flush();
  expect(open).not.toHaveBeenCalled();
});

it('opens another address at once while one session is still binding its identity', async () => {
  queueNativeConversationInbox('s', fixture.db);
  let release!: (value: string) => void;
  const open = vi.fn(({ sessionId }: { sessionId: string }) => sessionId === 's' ? new Promise<string>(resolve => { release = resolve; }) : Promise.resolve('dm-second'));
  host = startNativeConversationInboxHost({ open, failed: error => { throw error; } });
  queueNativeConversationInbox('second', fixture.db); publishNativeConversationInbox();
  await vi.waitFor(() => expect(pendingNativeConversationInbox()).toEqual([{ sessionId: 's', projectId: 'p' }]));
  publishNativeConversationInbox(); // the session still opening is not asked twice
  release('dm'); await host.flush();
  expect(open.mock.calls.map(([target]) => target.sessionId)).toEqual(['s', 'second']);
  expect(pendingNativeConversationInbox()).toEqual([]);
});

it('retries each failed address 15 s after its own failure: a later failure does not push an earlier retry back', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    queueNativeConversationInbox('s', fixture.db); queueNativeConversationInbox('second', fixture.db);
    // `s` fails at once; `second` fails 14 s later.
    const open = vi.fn(({ sessionId }: { sessionId: string }) => sessionId === 's' ? Promise.reject(new Error('offline'))
      : new Promise<string>((_resolve, reject) => { setTimeout(() => reject(new Error('offline')), 14_000); }));
    host = startNativeConversationInboxHost({ open, failed: () => {} });
    const asked = () => open.mock.calls.map(([target]) => target.sessionId);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(asked()).toEqual(['s', 'second']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(asked(), 's retried at 15 s, alone').toEqual(['s', 'second', 's']);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(asked(), 'second retried at 29 s, 15 s after its own failure').toEqual(['s', 'second', 's', 'second']);
  } finally { vi.useRealTimers(); }
});

it('a retry reads only its own request: another row is not read again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    queueNativeConversationInbox('s', fixture.db);
    const open = vi.fn(async (_target: { sessionId: string }): Promise<string> => { throw new Error('offline'); });
    const failed = vi.fn();
    host = startNativeConversationInboxHost({ open, failed });
    await vi.advanceTimersByTimeAsync(0);
    // A row the whole-inbox read would refuse: the retry of `s` never reads it.
    fixture.sqlite.prepare('INSERT INTO kv(key,value,updated_at) VALUES(?,?,?)').run('native-conversation-inbox:second', JSON.stringify({ projectId: '' }), 1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(open.mock.calls.map(([target]) => target.sessionId)).toEqual(['s', 's']);
    expect(failed).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('stops retrying while a task is archived, and opens its address once it is unarchived and takes a turn', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    queueNativeConversationInbox('s', fixture.db);
    const open = vi.fn(async (_target: { sessionId: string }): Promise<string> => { throw new Error('offline'); });
    host = startNativeConversationInboxHost({ open, failed: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    fixture.sqlite.prepare("UPDATE sessions SET archived_at = '2026-12-31T00:00:00Z' WHERE id = 's'").run();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(open).toHaveBeenCalledTimes(1);
    fixture.sqlite.prepare("UPDATE sessions SET archived_at = NULL WHERE id = 's'").run();
    open.mockImplementation(async () => 'dm');
    expect(queueNativeConversationInbox('s', fixture.db)).toBe(true);
    publishNativeConversationInbox(); await host.flush();
    expect(open).toHaveBeenCalledTimes(2);
    expect(pendingNativeConversationInbox()).toEqual([]);
  } finally { vi.useRealTimers(); }
});
