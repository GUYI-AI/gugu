import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  set: vi.fn(async (_sessionId: string, _providerSessionId: string): Promise<unknown> => ({ success: true, data: undefined })),
  clearMissing: vi.fn(async (_sessionId: string, _providerSessionId: string) => false),
}));
vi.mock('@main/core/sessions/set-session-id', async (original) => ({ ...(await original<object>()), setProviderSessionId: h.set }));
vi.mock('@main/core/sessions/mark-provider-session-missing', async (original) => ({
  ...(await original<object>()), clearProviderSessionMissing: h.clearMissing,
}));

const own = vi.hoisted(() => vi.fn(async (_sessionId: string, _providerSessionId: string) => {}));
vi.mock('../sandbox-plan', async (original) => ({ ...(await original<object>()), requireOwnAgentSession: own }));

import { persistReturnedProviderSessionId } from './host';

beforeEach(() => vi.clearAllMocks());

it('writes the session id its agent returned, and clears a stale missing mark', async () => {
  await expect(persistReturnedProviderSessionId('s', 'native-1')).resolves.toBeUndefined();
  expect(h.set).toHaveBeenCalledWith('s', 'native-1');
  expect(h.clearMissing).toHaveBeenCalledWith('s', 'native-1');
});

it('fails the start when the id cannot be written: a session with no id is read without its record', async () => {
  h.set.mockResolvedValueOnce({ success: false, error: { type: 'session-not-found', message: 's' } });
  await expect(persistReturnedProviderSessionId('s', 'native-1')).rejects.toThrow(/session id native-1 .*could not be written: session-not-found/);
  expect(h.clearMissing).not.toHaveBeenCalled();
});

it('fails the start of a sandboxed session that answered with another one\'s agent session, and writes nothing', async () => {
  own.mockRejectedValueOnce(new Error('of another one'));
  await expect(persistReturnedProviderSessionId('s', 'native-1')).rejects.toThrow('of another one');
  expect(h.set).not.toHaveBeenCalled();
});
