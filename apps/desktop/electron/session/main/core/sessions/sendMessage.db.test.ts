import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  // session-life owns every session; here only its enqueue boundary is observed.
  enqueue: vi.fn((_input: Record<string, unknown>): { seq: number; state: string } => ({ seq: 1, state: 'queued' })),
  messageTransport: 'router' as 'router' | 'none',
}));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@gugu/session-plugins/agents', () => ({
  resolveSessionpageSessionIntegration: () => ({ identity: 'addressable', messageTransport: mocks.messageTransport }),
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('./session-life', () => ({ sessionLife: () => ({ enqueue: mocks.enqueue }) }));

import { sendMessage } from './sendMessage';

describe('sendMessage hands every session\'s message to session-life', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  const target = { projectId: 'project-1', sessionId: 'acp-1' };

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, title, provider, runtime, config) VALUES
        ('acp-1', 'project-1', 'Conversation', 'codex', 'acp', '{"version":"1","type":"acp"}'),
        ('tui-1', 'project-1', 'Terminal', 'amp', 'pty', '{"version":"1","type":"pty"}');
    `);
    mocks.enqueue.mockReset();
    mocks.messageTransport = 'router';
  });

  afterEach(() => {
    fixture.close();
    mocks.db = undefined;
  });

  it('enqueues the exact message (id, text, kind, delivery) and nothing else', async () => {
    mocks.enqueue.mockReturnValueOnce({ seq: 1, state: 'queued' });
    const delivery = { queue: true as const, coalesceKey: 'session:caller:paper' };
    await expect(sendMessage({ ...target, clientMessageId: 'm-1', text: 'paper 5', kind: 'session-direct', delivery }))
      .resolves.toEqual({ id: 'm-1', status: 'queued' });
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'acp-1', messageId: 'm-1', text: 'paper 5', kind: 'session-direct', delivery,
    });

    mocks.enqueue.mockReturnValueOnce({ seq: 2, state: 'queued' });
    await sendMessage({ projectId: 'project-1', sessionId: 'tui-1', clientMessageId: 'm-2', text: 'hello' });
    expect(mocks.enqueue).toHaveBeenLastCalledWith({ sessionId: 'tui-1', messageId: 'm-2', text: 'hello', kind: 'ordinary' });
    expect(fixture.sqlite.prepare('SELECT id FROM messages').all()).toEqual([]);
  });

  it.each([
    ['queued', 'queued'],
    ['dispatching', 'queued'],
    ['accepted', 'delivered'],
    ['unknown', 'outcome-unknown'],
  ] as const)('maps a %s receipt to %s', async (state, status) => {
    mocks.enqueue.mockReturnValueOnce({ seq: 1, state });
    await expect(sendMessage({ ...target, clientMessageId: 'm', text: 'hi', kind: 'session-direct' }))
      .resolves.toEqual({ id: 'm', status });
  });

  it('a message whose receipt already failed is a caller-visible failure', async () => {
    mocks.enqueue.mockReturnValueOnce({ seq: 1, state: 'failed' });
    await expect(sendMessage({ ...target, clientMessageId: 'm-failed', text: 'hi', kind: 'session-direct' }))
      .rejects.toMatchObject({ code: 'SESSION_DIRECT_NOT_LIVE', message: expect.stringContaining('m-failed already failed') });
  });

  it('refuses a terminal harness that declares no message transport, and a session that does not exist, before any row', async () => {
    mocks.messageTransport = 'none';
    await expect(sendMessage({ projectId: 'project-1', sessionId: 'tui-1', clientMessageId: 'm-none', text: 'hi' }))
      .rejects.toThrow('does not declare a session message transport');
    await expect(sendMessage({ projectId: 'project-1', sessionId: 'gone', clientMessageId: 'm-gone', text: 'hi' }))
      .rejects.toThrow('session not found');
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});
