import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmuxSessionName } from '@main/core/pty/tmux-session-name';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { stopSessionByPerson } from './session-transport-stop';

const { exec, settleSessionExited } = vi.hoisted(() => ({ exec: vi.fn(), settleSessionExited: vi.fn() }));
vi.mock('@main/core/execution-context/local-execution-context', () => ({
  LocalExecutionContext: class { supportsLocalSpawn = false; exec = exec; },
}));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { settleSessionExited } }));
vi.mock('./session-life', () => ({ sessionLife: () => ({ interrupt: vi.fn() }) }));
vi.mock('@main/db/client', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: () => [session] }) }) }) },
}));

const session = { id: 'old-engine', projectId: 'project', runtime: 'pty' };
const name = makeTmuxSessionName(makePtySessionId(session.projectId, session.id, session.id));
const alive = { stdout: name, stderr: '' };
const gone = { stdout: 'another-session', stderr: '' };

beforeEach(() => {
  exec.mockReset().mockResolvedValueOnce(alive);
  settleSessionExited.mockClear();
});

it('keeps a detached terminal stoppable when kill fails and the pane survives', async () => {
  const refused = new Error('stop refused');
  exec.mockRejectedValueOnce(refused).mockResolvedValueOnce(alive);
  await expect(stopSessionByPerson(session.id)).rejects.toBe(refused);
  expect(exec).toHaveBeenNthCalledWith(2, 'tmux', ['kill-session', '-t', name]);
  expect(settleSessionExited).not.toHaveBeenCalled();

  exec.mockResolvedValueOnce(alive).mockResolvedValueOnce(gone).mockResolvedValueOnce(gone);
  await stopSessionByPerson(session.id);
  expect(settleSessionExited).toHaveBeenCalledTimes(1);
});

it('accepts a pane that already disappeared between list and kill', async () => {
  exec.mockRejectedValueOnce(new Error('already gone')).mockResolvedValueOnce(gone);
  await stopSessionByPerson(session.id);
  expect(settleSessionExited).toHaveBeenCalledTimes(1);
});

it('does not settle on a successful command if the pane is still listed', async () => {
  exec.mockResolvedValueOnce(gone).mockResolvedValueOnce(alive);
  await expect(stopSessionByPerson(session.id)).rejects.toThrow('still running');
  expect(settleSessionExited).not.toHaveBeenCalled();
});

it('reports a failed verification rather than assuming the pane is gone', async () => {
  exec.mockResolvedValueOnce(gone).mockRejectedValueOnce(new Error('list failed'));
  await expect(stopSessionByPerson(session.id)).rejects.toThrow('list failed');
  expect(settleSessionExited).not.toHaveBeenCalled();
});
