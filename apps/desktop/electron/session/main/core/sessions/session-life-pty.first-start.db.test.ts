import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gen } from '@gugu/core/local/session-life/types';
import type { AppDb } from '@main/db/client';

// A terminal session interrupted at each point of its first start, then opened again: what does the next start send?
// A kill is a leg that is simply dropped (no catch, no teardown runs), as when the app or the server dies.

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  startSession: vi.fn(),
  hadTurn: false,
  exit: null as null | ((exit: { cause: Error; code: number; signal: undefined }) => void),
}));

vi.mock('@main/db/client', () => ({ get db() { return mocks.db; } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/core/projects/utils', () => ({ persistedWorkspacePath: () => '/repo', resolveSession: () => ({ sessions: { startSession: mocks.startSession, ownsSession: () => false } }) }));
vi.mock('../projects/utils', () => ({ persistedWorkspacePath: () => '/repo', resolveSession: () => ({ sessions: { startSession: mocks.startSession, ownsSession: () => false } }) }));
vi.mock('@main/core/acp/runtime-process/host', () => ({ provisionStartIdentity: async () => null }));
vi.mock('./agent-display-name', () => ({ sessionAgentDisplayName: async () => undefined }));
vi.mock('./getSessions', async () => {
  const { sessions } = await import('@main/db/schema');
  const { mapSessionRowToSession } = await import('./utils');
  return { getSessions: async () => mocks.db!.select().from(sessions).all().map((row) => mapSessionRowToSession(row)) };
});
// With no turn kept and no record to read one from, the real one ends in the record not being found.
vi.mock('../session-timeline/recorded-turn', () => ({ sessionHasRecordedTurn: async () => {
  if (mocks.hadTurn) return true;
  throw Object.assign(new Error('record not found'), { name: 'SessionRecordNotFoundError' });
} }));
vi.mock('./pty-engine-life', () => ({ claimPtyEngine: () => {}, releasePtyEngine: () => {}, onPtyEngineExit: (_id: string, cb: typeof mocks.exit) => { mocks.exit = cb; return () => {}; } }));
vi.mock('./session-delivery-live', () => ({ clearDeliveryLive: () => {}, untilDeliveryLive: async () => {} }));
vi.mock('./session-service', () => ({ sessionService: { ensureSessionMounted: async () => {} } }));

import { createPtyLegAdapter } from './session-life-pty';

const FRESH = [false, 'hi'];
const RESUME = [true, undefined];
const ctx = () => ({ gen: { attempt: 1 } as unknown as Gen, signal: new AbortController().signal });

let fixture: Awaited<ReturnType<typeof openFixture>>;
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'first-start-'));
  vi.stubEnv('GUGU_HOME', root);
  vi.stubEnv('HOME', root);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'));
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  mocks.hadTurn = false;
  mocks.startSession.mockReset().mockResolvedValue(undefined);
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo')`);
});

afterEach(async () => {
  fixture.close();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function seed(provider: string, providerSessionId: string | null = null) {
  fixture.sqlite
    .prepare(`INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config, provider_session_id) VALUES ('s', 'p', NULL, ?, 'pty', ?, ?)`)
    .run(provider, '{"version":"1","type":"pty","agentDisplayName":"hi","initialPrompt":"hi"}', providerSessionId);
  fixture.sqlite.exec(`PRAGMA foreign_keys = OFF; UPDATE sessions SET workspace_id = 'w' WHERE id = 's'`);
}

/** Claude writes its transcript under the id it was given once a first line is submitted. */
async function writeRecord() {
  const record = join(root, 'claude', 'projects', '-repo', 's.jsonl');
  await mkdir(dirname(record), { recursive: true });
  await writeFile(record, `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 's', message: { role: 'user', content: 'hi' } })}\n`);
}

async function leg(upTo: 'process' | 'channel') {
  const adapter = createPtyLegAdapter('s');
  await adapter.run('identity', {} as never, ctx());
  await adapter.run('process', {} as never, ctx());
  adapter.onExit({} as never, () => {});
  if (upTo === 'channel') await adapter.run('channel', {} as never, ctx());
  return adapter;
}

/** Killed while the spawn itself is still under way. */
async function killedDuringSpawn() {
  mocks.startSession.mockReturnValueOnce(new Promise(() => {}));
  const adapter = createPtyLegAdapter('s');
  await adapter.run('identity', {} as never, ctx());
  void adapter.run('process', {} as never, ctx());
  await vi.waitFor(() => expect(mocks.startSession).toHaveBeenCalledOnce());
}

/** What the next open hands the engine: [is it a resume, the startup prompt]. */
async function reopened() {
  mocks.startSession.mockClear().mockResolvedValue(undefined);
  await leg('process');
  return mocks.startSession.mock.calls[0]?.slice(2, 4);
}

const column = () => (fixture.sqlite.prepare(`SELECT provider_session_id AS id, json_extract(config, '$.providerSessionState') AS state FROM sessions`).get() as { id: string | null; state: string | null });

// A: the engine takes Gugu's id and keeps a record we can read. B: the engine names its own sessions.
// C: we have no way to read its records.
const GROUPS = [['A', 'claude'], ['B', 'codex'], ['B', 'opencode'], ['C', 'cursor']] as const;

describe.each(GROUPS)('group %s (%s): interrupted first start', (_group, provider) => {
  beforeEach(() => seed(provider));

  it('#1 start throws', async () => {
    mocks.startSession.mockRejectedValueOnce(new Error('boom'));
    await expect(leg('process')).rejects.toThrow('boom');
    expect(await reopened()).toEqual(FRESH);
  });

  it('#2 killed during the spawn', async () => {
    await killedDuringSpawn();
    expect(await reopened()).toEqual(FRESH);
  });

  it('#3 killed after the spawn, before the engine wrote anything', async () => {
    await leg('process');
    expect(await reopened()).toEqual(FRESH);
  });

  it.each(['itself', 'person'] as const)('#6/#8 ended before the channel came up, by %s', async (by) => {
    const adapter = await leg('process');
    if (by === 'itself') mocks.exit!({ cause: new Error('exit 3'), code: 3, signal: undefined });
    await adapter.teardown({ process: { projectId: 'p' } } as never, { gen: ctx().gen } as never);
    expect(await reopened()).toEqual(FRESH);
  });
});

describe('after the engine has the conversation', () => {
  it('#4 A: record written, channel not up', async () => {
    seed('claude');
    await leg('process');
    await writeRecord();
    expect(await reopened()).toEqual(RESUME);
  });

  it('#5 A: channel up and a line said', async () => {
    seed('claude');
    await leg('channel');
    await writeRecord();
    expect(await reopened()).toEqual(RESUME);
  });

  it('#5 B: the engine reported its own id', async () => {
    seed('codex');
    await leg('channel');
    fixture.sqlite.exec(`UPDATE sessions SET provider_session_id = 'thread-1'`);
    expect(await reopened()).toEqual(RESUME);
  });

  it('#5 B: channel up, the engine reported no id', async () => {
    seed('opencode');
    await leg('channel');
    expect(await reopened()).toEqual(FRESH);
  });

  it('#5 C: channel up', async () => {
    seed('cursor');
    await leg('channel');
    expect(await reopened()).toEqual(RESUME);
  });

  it('#9 A: the id was cleared (start over) while the record is there', async () => {
    seed('claude');
    await writeRecord();
    expect(await reopened()).toEqual(RESUME);
  });
});

it('#9 A: started over after its record was lost: a first start again', async () => {
  seed('claude');
  mocks.hadTurn = true;
  expect(await reopened()).toEqual(FRESH);
});

it('a first start whose engine ends by itself is not marked as having lost its record', async () => {
  seed('claude', 's');
  const adapter = await leg('process');
  mocks.exit!({ cause: new Error('exit 3'), code: 3, signal: undefined });
  await adapter.teardown({ process: { projectId: 'p' } } as never, { gen: ctx().gen } as never);
  expect(column().state).toBeNull();
});

describe('rows an earlier version left with the claim written before the spawn', () => {
  it('#14 A: with a record, resumes', async () => {
    seed('claude', 's');
    await writeRecord();
    expect(await reopened()).toEqual(RESUME);
  });

  it('#15 A: no record and no turn: never started, starts now with its prompt', async () => {
    seed('claude', 's');
    expect(await reopened()).toEqual(FRESH);
  });

  it('#12 A: no record but it had a turn: the record was lost, not a new conversation', async () => {
    seed('claude', 's');
    mocks.hadTurn = true;
    mocks.startSession.mockRejectedValueOnce(Object.assign(new Error('No conversation found with session ID: s'), { code: -32600 }));
    const adapter = createPtyLegAdapter('s');
    await adapter.run('identity', {} as never, ctx());
    await adapter.run('process', {} as never, ctx()).catch(() => {});
    expect(mocks.startSession.mock.calls[0]?.slice(2, 4)).toEqual(RESUME);
    expect(column().id).toBe('s');
  });
});
