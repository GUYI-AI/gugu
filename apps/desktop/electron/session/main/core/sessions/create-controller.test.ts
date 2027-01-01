import { beforeEach, expect, it, vi } from 'vitest';
import type { CreateSessionParams } from '@shared/core/sessions/create-session';

const calls = vi.hoisted(() => ({ create: vi.fn(), provision: vi.fn(), admit: vi.fn(), restart: vi.fn(), withdraw: vi.fn(), bind: vi.fn(), waited: vi.fn() }));
vi.mock('./session-service', () => ({ sessionService: { createSessionStartingNow: calls.create, provisionWorkspace: calls.provision } }));
vi.mock('./session-birth-identity', () => ({ withdrawRefusedCreation: calls.withdraw }));
vi.mock('./session-life-creation', () => ({ admitFirstMessages: calls.admit, startAfterWorkspace: calls.restart, bindAtCreation: calls.bind }));
vi.mock('./operations/getProjectWorkspaces', () => ({ getProjectWorkspaces: vi.fn() }));
import { createAndProvision } from './create-controller';

const input = { projectId: 'project', sessionConfig: { initialSession: { id: 'new-task' } } } as CreateSessionParams;
beforeEach(() => {
  vi.clearAllMocks();
  calls.create.mockResolvedValue({ success: true, data: { created: {}, admitted: Promise.resolve({ success: true }) } });
  calls.provision.mockResolvedValue({ success: true, data: { path: '/workspace', workspaceId: 'workspace' } });
  calls.admit.mockResolvedValue(undefined);
  calls.waited.mockResolvedValue(null);
  calls.bind.mockReturnValue(calls.waited);
});

it('creates the task, admits its initial turn, then prepares it, within one RPC', async () => {
  const result = await createAndProvision(input);
  expect(result).toEqual({ stage: 'provision', result: { success: true, data: { path: '/workspace', workspaceId: 'workspace' } } });
  expect(calls.create).toHaveBeenCalledExactlyOnceWith(input);
  expect(calls.provision).toHaveBeenCalledExactlyOnceWith('new-task');
  expect(calls.admit).toHaveBeenCalledExactlyOnceWith('new-task', true);
  // The first turn is queued before the wait for the workspace: a stop pressed during that wait holds it.
  expect(calls.create.mock.invocationCallOrder[0]).toBeLessThan(calls.admit.mock.invocationCallOrder[0]);
  expect(calls.admit.mock.invocationCallOrder[0]).toBeLessThan(calls.provision.mock.invocationCallOrder[0]);
  // The wait is opened before its start is sent, and answered once that start bound the identity.
  expect(calls.bind).toHaveBeenCalledExactlyOnceWith('new-task');
  expect(calls.bind.mock.invocationCallOrder[0]).toBeLessThan(calls.admit.mock.invocationCallOrder[0]);
  expect(calls.provision.mock.invocationCallOrder[0]).toBeLessThan(calls.waited.mock.invocationCallOrder[0]);
  expect(calls.waited).toHaveBeenCalledExactlyOnceWith(true);
});

it('reports a start that bound no identity in time as a task to retry, not a prepared one', async () => {
  calls.waited.mockResolvedValueOnce('Session new-task: its start is still binding its identity after 15 s');
  expect(await createAndProvision(input)).toEqual({ stage: 'provision-error', message: 'Session new-task: its start is still binding its identity after 15 s' });
});

it('withdraws a new task outside a chat only for a resource refusal, returning the exact sentence', async () => {
  const message = '智能体已到上限（137/137）。归档不用的就能再建。';
  calls.waited.mockResolvedValueOnce(message);
  expect(await createAndProvision(input)).toEqual({
    stage: 'create', result: { success: false, error: { type: 'provision-failed', message } },
  });
  expect(calls.withdraw).toHaveBeenCalledExactlyOnceWith('project', 'new-task');
  calls.waited.mockResolvedValueOnce('failed: Error: network unavailable');
  expect(await createAndProvision(input)).toEqual({ stage: 'provision-error', message: 'failed: Error: network unavailable' });
  expect(calls.withdraw).toHaveBeenCalledOnce();
});

it('does not prepare or admit a task which creation refused', async () => {
  const failure = { success: false, error: { type: 'project-not-found' } };
  calls.create.mockResolvedValueOnce(failure);
  expect(await createAndProvision(input)).toEqual({ stage: 'create', result: failure });
  expect(calls.provision).not.toHaveBeenCalled();
  expect(calls.admit).not.toHaveBeenCalled();
});

it('reports a preparation exception as an existing task, preserving the actual reason', async () => {
  calls.provision.mockRejectedValueOnce(new Error('The workspace could not be mounted'));
  expect(await createAndProvision(input)).toEqual({ stage: 'provision-error', message: 'The workspace could not be mounted' });
  expect(calls.create).toHaveBeenCalledOnce();
  // Its first turn was queued before the workspace was asked for; its start reports the workspace for itself.
  expect(calls.admit).toHaveBeenCalledExactlyOnceWith('new-task', true);
  expect(calls.restart).not.toHaveBeenCalled();
  expect(calls.waited).toHaveBeenCalledExactlyOnceWith(false);
});

it('tells the session its workspace is mounted, so a start that failed for want of it is tried again', async () => {
  const { sessionCreateController } = await import('./create-controller');
  await sessionCreateController.provisionWorkspace('new-task');
  expect(calls.provision.mock.invocationCallOrder[0]).toBeLessThan(calls.restart.mock.invocationCallOrder[0]);
  expect(calls.restart).toHaveBeenCalledExactlyOnceWith('new-task');
});

// GUYI-AI/gugu-dev#2550: a creation in a chat is prepared and started while the chat answers.
it('prepares and admits the task while its chat answers, then takes it back whole when the chat refuses', async () => {
  const refusal = { success: false, error: { type: 'provision-failed', message: 'provision_agent_in_chat failed (400): member_limit_reached' } };
  let answer!: (value: unknown) => void;
  calls.create.mockResolvedValueOnce({ success: true, data: { created: {}, admitted: new Promise((resolve) => { answer = resolve; }) } });
  const pending = createAndProvision(input);
  await vi.waitFor(() => expect(calls.admit).toHaveBeenCalledExactlyOnceWith('new-task', true));
  answer(refusal);
  expect(await pending).toEqual({ stage: 'create', result: refusal });
  expect(calls.withdraw).toHaveBeenCalledExactlyOnceWith('project', 'new-task');
  expect(calls.waited).toHaveBeenCalledExactlyOnceWith(false);
});
