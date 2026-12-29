import { openFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { onSandboxHostAsked, withdrawSandboxHostAsks } from './sandbox-host-ask';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, ask: vi.fn() }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('no test database'); return mocks.db; } }));
vi.mock('@main/core/asks', () => ({ ask: mocks.ask }));

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  mocks.ask.mockReset();
  fixture.sqlite.exec(`
    INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime, config) VALUES ('boxed', 'project-1', 'claude', 'acp', '{"version":"1","type":"acp","sandbox":true,"permissionMode":"edit"}');
  `);
});
afterEach(() => { fixture.close(); mocks.db = undefined; });

const reach = async (host: string, requestId = host) => {
  const answer = vi.fn(async () => {});
  await onSandboxHostAsked({ sessionId: 'boxed', requestId, host }, answer);
  return answer;
};
const remembered = async () => (await fixture.db.select().from(sessions).where(eq(sessions.id, 'boxed')))[0]?.config?.sandboxHosts;

describe('a host a sandboxed program reaches for', () => {
  it.each([['allow', true], ['decline', false]] as const)('answered %s, is asked again the next time', async (optionId, allowed) => {
    mocks.ask.mockResolvedValue({ optionId, by: 'desktop' });
    expect(await reach('example.com')).toHaveBeenCalledWith(allowed);
    await reach('example.com');
    expect(mocks.ask).toHaveBeenCalledTimes(2);
    expect(await remembered()).toBeUndefined();
  });

  it('allowed for this session, is not asked about again there', async () => {
    mocks.ask.mockResolvedValue({ optionId: 'allow_session', by: 'phone' });
    expect(await reach('example.com')).toHaveBeenCalledWith(true);
    expect(await reach('example.com')).toHaveBeenCalledWith(true);
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(await remembered()).toEqual(['example.com']);
  });

  it('connects without asking at full access, but not while planning', async () => {
    const tier = (planMode: boolean) => fixture.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?')
      .run(JSON.stringify({ version: '1', type: 'acp', sandbox: true, permissionMode: 'full-access', planMode }), 'boxed');
    tier(false);
    expect(await reach('example.com')).toHaveBeenCalledWith(true);
    expect(mocks.ask).not.toHaveBeenCalled();
    tier(true);
    mocks.ask.mockResolvedValue({ optionId: 'decline', by: 'desktop' });
    expect(await reach('example.com')).toHaveBeenCalledWith(false);
    expect(mocks.ask).toHaveBeenCalledOnce();
  });

  it('stays shut, and says why, when asking fails', async () => {
    mocks.ask.mockRejectedValue(new Error('no timeline'));
    const answer = vi.fn(async () => {});
    await expect(onSandboxHostAsked({ sessionId: 'boxed', requestId: 'one', host: 'example.com' }, answer)).rejects.toThrow('no timeline');
    expect(answer).toHaveBeenCalledWith(false);
  });

  it.each(['timeout', 'withdrawn', 'unavailable'] as const)('stays shut when the ask ends %s', async (end) => {
    mocks.ask.mockResolvedValue(end);
    expect(await reach('example.com')).toHaveBeenCalledWith(false);
  });

  it('withdraws the card when the program stops waiting, or its runtime is gone', async () => {
    mocks.ask.mockImplementation((_session: string, _request: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve('withdrawn'), { once: true })));
    const first = reach('a.example', 'one');
    const second = reach('b.example', 'two');
    await vi.waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(2));
    await onSandboxHostAsked({ sessionId: 'boxed', requestId: 'one', host: null }, async () => {});
    expect(await first).toHaveBeenCalledWith(false);
    withdrawSandboxHostAsks();
    expect(await second).toHaveBeenCalledWith(false);
  });
});
