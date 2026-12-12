import { openFixture } from '@tooling/utils/db';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { sessions } from '@main/db/schema';

const state = vi.hoisted(() => ({ db: undefined as AppDb | undefined, emit: vi.fn(), error: vi.fn() }));
vi.mock('@main/db/client', () => ({ get db() { return state.db; } }));
vi.mock('@main/lib/events', () => ({ events: { emit: state.emit } }));
vi.mock('@main/lib/logger', () => ({ log: { error: state.error } }));
const { recordSessionRecordLocation, observeSessionRecordLocation } = await import('./session-record-location');

let fixture: Awaited<ReturnType<typeof openFixture>>;
const nativeId = '01a23857-43de-7223-8104-0d01219f9cb4';
const path = join(tmpdir(), `rollout-2026-12-03T00-00-00-${nativeId}.jsonl`);
beforeEach(async () => {
  fixture = await openFixture('empty'); state.db = fixture.db; state.emit.mockClear(); state.error.mockClear();
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'Project', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime, config)
    VALUES ('stored', 'p', 'codex', 'acp', '{"version":"1","type":"acp","model":"chosen"}');`);
});
afterEach(() => { fixture.close(); state.db = undefined; });

it('persists the native identity and path for a cold reader, without changing the chosen model', () => {
  recordSessionRecordLocation('stored', 'codex', nativeId, path);
  // Read a fresh database row through the versioned schema; no runtime/cache is consulted.
  expect(fixture.db.select().from(sessions).get()?.config).toMatchObject({
    model: 'chosen', nativeRecord: { providerSessionId: nativeId, path },
  });
  recordSessionRecordLocation('stored', 'codex', nativeId, path);
  expect(state.emit).toHaveBeenCalledTimes(1);
});

it('rejects another thread, a relative path and a non-rollout file before updating storage', () => {
  for (const invalid of [path.replace(nativeId, 'another-thread'), `rollout-${nativeId}.jsonl`, join(tmpdir(), `${nativeId}.jsonl`)]) {
    expect(() => recordSessionRecordLocation('stored', 'codex', nativeId, invalid)).toThrow('does not match');
  }
  expect(fixture.db.select().from(sessions).get()?.config?.nativeRecord).toBeUndefined();
  expect(state.emit).not.toHaveBeenCalled();
});

it('does not create a stored conversation for a runtime-only view', () => {
  recordSessionRecordLocation('runtime-view', 'codex', nativeId, path);
  expect(fixture.db.select().from(sessions).all()).toHaveLength(1);
  expect(state.emit).not.toHaveBeenCalled();
});

it('logs an invalid native observation without aborting either startup surface', () => {
  expect(() => observeSessionRecordLocation('stored', 'codex', nativeId, 'relative.jsonl')).not.toThrow();
  expect(state.error).toHaveBeenCalledWith('Harness reported an invalid session record location', expect.objectContaining({ sessionId: 'stored', error: expect.stringContaining('does not match') }));
  expect(fixture.db.select().from(sessions).get()?.config?.nativeRecord).toBeUndefined();
  expect(state.emit).not.toHaveBeenCalled();
});

it("stores the transcript path Claude Code's bridge reports, checked against the session id; other harnesses report none", () => {
  const claudeId = '750ff029-a00c-4aba-9a3a-1c407b16e927';
  // The shape the bridge reported on a real build (mac1): `<config root>/projects/<folder>/<session id>.jsonl`.
  const transcript = join(tmpdir(), '.claude', 'projects', '-Users-me-work', `${claudeId}.jsonl`);
  fixture.sqlite.exec(`INSERT INTO sessions (id, project_id, provider, runtime, config)
    VALUES ('claude-one', 'p', 'claude', 'acp', '{"version":"1","type":"acp"}'),
           ('gemini-one', 'p', 'gemini', 'acp', '{"version":"1","type":"acp"}');`);
  for (const invalid of [transcript.replace(claudeId, 'another-session'), `${claudeId}.jsonl`]) {
    expect(() => recordSessionRecordLocation('claude-one', 'claude', claudeId, invalid)).toThrow('does not match');
  }
  recordSessionRecordLocation('claude-one', 'claude', claudeId, transcript);
  const config = (id: string) => fixture.db.select().from(sessions).all().find((row) => row.id === id)?.config;
  expect(config('claude-one')?.nativeRecord).toEqual({ providerSessionId: claudeId, path: transcript });
  expect(state.emit).toHaveBeenCalledExactlyOnceWith(expect.anything(), { sessionId: 'claude-one', projectId: 'p', changes: { nativeRecordPath: true } });
  recordSessionRecordLocation('gemini-one', 'gemini', 'g-1', join(tmpdir(), 'g-1.jsonl'));
  expect(config('gemini-one')?.nativeRecord).toBeUndefined();
});
