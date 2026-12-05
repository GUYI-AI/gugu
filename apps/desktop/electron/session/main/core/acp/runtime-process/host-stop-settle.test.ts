import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  closeFork: vi.fn(async (_id: string) => {}),
  release: vi.fn(async (_id: string | null) => {}),
  toolWaits: vi.fn((_id: string) => {}),
}));
vi.mock('@main/core/sessions/runtime-fork-ownership', async (original) => ({
  ...(await original<object>()), closeRuntimeForkOwnershipForRuntimeSession: h.closeFork,
}));
vi.mock('@main/core/acp/emdash-platform-injector', async (original) => ({
  ...(await original<object>()), releaseEmdashPlatformSession: h.release,
}));
vi.mock('../../asks/human-tool-wait', () => ({ stopHumanToolWaits: h.toolWaits }));

import { stopAcpSessionAndSettle } from './host';

const NOT_RUNNING = new Error('Managed process is not running');

/** A worker lease whose process state the test sets; the client fails the way a dead worker's wire does. */
function worker(running: () => boolean) {
  const client = {
    stopSession: vi.fn(async (): Promise<unknown> => { if (!running()) throw NOT_RUNNING; return { success: true, data: undefined }; }),
    adapterProvenance: vi.fn(async (): Promise<unknown> => { if (!running()) throw NOT_RUNNING; return null; }),
  };
  return { client, lease: { client: client as never, running } };
}

beforeEach(() => vi.clearAllMocks());

it('a worker that died before the stop is not asked anything: the session settles its fork and ticket', async () => {
  const { client, lease } = worker(() => false);
  await expect(stopAcpSessionAndSettle(lease, 's')).resolves.toBeUndefined();
  expect(client.stopSession).not.toHaveBeenCalled();
  expect(client.adapterProvenance).not.toHaveBeenCalled();
  expect(h.toolWaits).toHaveBeenCalledWith('s');
  expect(h.closeFork).toHaveBeenCalledWith('s');
  expect(h.release).toHaveBeenCalledWith('s');
});

it('a running worker is stopped as before and then the session settles', async () => {
  const { client, lease } = worker(() => true);
  await stopAcpSessionAndSettle(lease, 's');
  expect(client.stopSession).toHaveBeenCalledWith({ sessionId: 's' }, undefined);
  expect(client.adapterProvenance).not.toHaveBeenCalled();
  expect(h.closeFork).toHaveBeenCalledWith('s');
  expect(h.release).toHaveBeenCalledWith('s');
});

it('a running worker that failed the stop and still holds the process fails loudly and settles nothing', async () => {
  const { client, lease } = worker(() => true);
  client.stopSession.mockResolvedValueOnce({ success: false, error: { type: 'stop_failed', message: 'busy' } });
  client.adapterProvenance.mockResolvedValueOnce({ connectionKey: 'k', pid: 7 });
  await expect(stopAcpSessionAndSettle(lease, 's')).rejects.toThrow(/did not stop: busy/);
  expect(h.closeFork).not.toHaveBeenCalled();
  expect(h.release).not.toHaveBeenCalled();
});

it('a worker that dies during the stop owns nothing afterwards: the session settles instead of failing', async () => {
  let alive = true;
  const { client, lease } = worker(() => alive);
  client.stopSession.mockImplementationOnce(async () => { alive = false; throw NOT_RUNNING; });
  await expect(stopAcpSessionAndSettle(lease, 's')).resolves.toBeUndefined();
  expect(client.adapterProvenance).not.toHaveBeenCalled();
  expect(h.closeFork).toHaveBeenCalledWith('s');
  expect(h.release).toHaveBeenCalledWith('s');
});
