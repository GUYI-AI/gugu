// What an Agent hears of a password request when the process that had it open is gone (another account was chosen, Gugu
// restarted or crashed): against the real database and the real message queue, each start with its modules read anew.
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { hostCatalog } from '../../../../../shared/host-localization';
import type { PasswordRequestView, PasswordRunRequest } from '@gugu/core/shared/passwordBetaProtocol';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, refuse: false }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Test database not initialized'); return mocks.db; } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('./session-life', async () => {
  const { enqueuePending } = await vi.importActual<typeof import('./session-pending')>('./session-pending');
  return { sessionLife: () => ({ enqueue: (input: Parameters<typeof enqueuePending>[0]) => { if (mocks.refuse) throw new Error('database is locked'); return enqueuePending(input); } }) };
});

const base = { origin: 'https://site.example', agent: 'agent', agentName: 'Agent', sessionTitle: 'Task', deviceId: 'device', expiresAt: 0 };
const run = (requestId: string, sessionId = 's'): PasswordRunRequest => ({ ...base, kind: 'run', requestId, sessionId, name: 'Check', description: 'Checks.', command: 'check "$KEY"', cwd: '/work', secrets: [{ env: 'KEY', credential: 'Example', credentialId: 'c' }] });

describe('password requests left open by a process that is gone', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => {
    mocks.refuse = false;
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO workspaces (id, type, kind, location, path, key) VALUES ('root', 'local', 'project-root', 'local', '/repo', 'root');
      INSERT INTO projects (id, name, path, repository_workspace_id) VALUES ('p', 'P', '/repo', 'root');
      INSERT INTO sessions (id, project_id, workspace_id, title, runtime) VALUES ('s', 'p', 'root', 'T', 'acp'), ('gone', 'p', 'root', 'T', 'acp');
      UPDATE sessions SET archived_at = '2026-01-01' WHERE id = 'gone';
    `);
  });
  afterEach(() => { fixture.close(); mocks.db = undefined; vi.useRealTimers(); });
  /** A process of this account, from its start. */
  const start = async () => {
    vi.resetModules();
    (await import('../host-copy')).setSessionHostCopy(hostCatalog('zh-CN').sessionHost);
    return { ...await import('../../../../sessionpage/open-password-requests'), ...await import('../../../../sessionpage/password-beta-delivery') };
  };
  const told = () => (fixture.sqlite.prepare('SELECT content FROM messages ORDER BY rowid').all() as { content: string }[]).map(row => row.content);
  const kept = () => (fixture.sqlite.prepare("SELECT count(*) AS n FROM kv WHERE key LIKE 'open-password-request:%'").get() as { n: number }).n;

  it('tells each Agent once at the next start: not run, may have run, look first', async () => {
    const before = await start();
    before.rememberPasswordRequest(run('waiting'));
    before.rememberPasswordRequest(run('allowed'));
    before.passwordRunStarting('allowed');
    before.rememberPasswordRequest({ ...base, requestId: 'fill', sessionId: 's', maskedAccount: 'm***' });
    before.rememberPasswordRequest({ ...base, kind: 'save', requestId: 'save', sessionId: 's' });
    // Its own are still open.
    await before.tellLapsedPasswordRequests();
    expect(told()).toEqual([]);

    await (await start()).tellLapsedPasswordRequests();
    const words = told();
    expect(words).toHaveLength(4);
    expect(words.find(text => text.includes('命令没有运行'))).toContain('咕咕切换了账号');
    expect(words.find(text => text.includes('可能已经跑了一部分'))).toContain('咕咕切换了账号');
    expect(words.filter(text => /requestId (fill|save)/.test(text))).toHaveLength(2);
    expect(kept()).toBe(0);
    await (await start()).tellLapsedPasswordRequests();
    expect(told()).toEqual(words);
  });

  it('keeps what could not be told for the next start, and a message already queued is not queued again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    (await start()).rememberPasswordRequest(run('waiting'));
    mocks.refuse = true;
    await (await start()).tellLapsedPasswordRequests();
    expect([told().length, kept()]).toEqual([0, 1]);
    mocks.refuse = false;
    // The process before told the Agent and stopped before it could forget the request.
    fixture.sqlite.exec("CREATE TRIGGER keep BEFORE DELETE ON kv BEGIN SELECT RAISE(ABORT, 'stopped'); END");
    await (await start()).tellLapsedPasswordRequests();
    // Later: the notice says when it was written, so the same one again would not read the same.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await (await start()).tellLapsedPasswordRequests();
    expect([told().length, kept()]).toEqual([1, 1]);
    fixture.sqlite.exec('DROP TRIGGER keep');
    await (await start()).tellLapsedPasswordRequests();
    expect([told().length, kept()]).toEqual([1, 0]);
  });

  it('forgets one whose outcome was told, and one whose session was archived', async () => {
    const now = await start();
    now.rememberPasswordRequest(run('done'));
    await now.deliverPasswordRunResult({ request: run('done'), decision: 'rejected' });
    now.rememberPasswordRequest(run('archived', 'gone'));
    expect([told().length, kept()]).toEqual([1, 1]);
    await (await start()).tellLapsedPasswordRequests();
    expect([told().length, kept()]).toEqual([1, 0]);
  });

  it('keeps no more of a request than its card shows', async () => {
    const now = await start(), view: PasswordRequestView = { ...base, requestId: 'fill', sessionId: 's', maskedAccount: 'm***', fills: [{ value: '账号', input: '#user', source: 'given', given: 'typed-by-the-agent' }] };
    now.rememberPasswordRequest(view);
    expect(JSON.stringify(fixture.sqlite.prepare('SELECT value FROM kv').all())).not.toMatch(/typed-by-the-agent|m\*\*\*/);
  });
});
