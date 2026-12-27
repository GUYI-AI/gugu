import { fail, ok } from '@gugu/session-shared';
import { describe, expect, it, vi } from 'vitest';
import { makeAcpHarness } from '../acp-test-support';
import { AcpRuntime } from '../runtime/runtime';
import { createAcpProcedures } from './procedures';

const prompt = { sessionId: 'session', prompt: { text: 'read this' } };

function promptFixture() {
  const { deps } = makeAcpHarness();
  const runtime = new AcpRuntime(deps);
  const dispatch = vi.spyOn(runtime, 'promptDetached');
  return { runtime, dispatch, procedures: createAcpProcedures(runtime) };
}

describe('ACP detached prompt RPC', () => {
  it('returns admission and consumes the separate completion handle once', async () => {
    const { dispatch, procedures } = promptFixture();
    dispatch.mockReturnValue(ok({
      admission: Promise.resolve(ok({ queued: true, steered: true })),
      completion: Promise.resolve(ok({ queued: false })),
    }));
    const admitted = await procedures.promptDetached({ ...prompt, steerIfBusy: true });
    expect(admitted).toEqual({ requestId: expect.any(String), queued: true, steered: true, declined: false });
    expect(admitted.requestId).not.toBe('');
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(prompt.sessionId, prompt.prompt, { steerIfBusy: true });
    const request = { requestId: admitted.requestId };
    const wait = procedures.waitPromptDetached(request);
    await expect(procedures.waitPromptDetached(request)).rejects.toThrow('was not found');
    await expect(wait).resolves.toEqual({ queued: false });
  });

  it('declines an immediately missing session without trying to stop it', async () => {
    const { runtime, dispatch, procedures } = promptFixture();
    const stop = vi.spyOn(runtime, 'stopSession');
    dispatch.mockReturnValue(fail<'conversation_not_found'>('conversation_not_found'));
    await expect(procedures.promptDetached(prompt)).resolves.toEqual({ requestId: '', queued: false, declined: true });
    expect(stop).not.toHaveBeenCalled();
  });

  it.each([false, true])('waits for the missing session teardown verdict (closing: %s)', async (closing) => {
    const { runtime, dispatch, procedures } = promptFixture();
    const stop = vi.spyOn(runtime, 'stopSession').mockResolvedValue(fail<'stop_failed'>('stop_failed', { message: 'still stopping' }));
    vi.spyOn(runtime, 'adapterProvenance').mockReturnValue(closing ? { connectionKey: 'transport', pid: 1, closing: true } : null);
    dispatch.mockReturnValue(ok({
      admission: Promise.resolve(fail<'conversation_not_found'>('conversation_not_found')),
      completion: Promise.resolve(ok({ queued: false })),
    }));
    if (closing) {
      await expect(procedures.promptDetached(prompt)).resolves.toEqual({ requestId: '', queued: false, declined: true, missing: true });
    } else {
      await expect(procedures.promptDetached(prompt)).rejects.toThrow('still stopping');
    }
    expect(stop).toHaveBeenCalledExactlyOnceWith(prompt.sessionId);
  });

  it('carries a live-setting refusal reason in the admission reply', async () => {
    const { dispatch, procedures } = promptFixture();
    dispatch.mockReturnValue(ok({
      admission: Promise.resolve(fail<'invalid_state'>('invalid_state', { message: 'model change failed' })),
      completion: Promise.resolve(ok({ queued: false })),
    }));
    await expect(procedures.promptDetached(prompt)).resolves.toEqual({
      requestId: '', queued: false, declined: true, reason: 'model change failed',
    });
  });

  it('preserves provider cancellation on a later wait RPC', async () => {
    const { dispatch, procedures } = promptFixture();
    dispatch.mockReturnValue(ok({
      admission: Promise.resolve(ok({ queued: false })),
      completion: Promise.resolve(fail('prompt_failed', {
        cause: { name: 'AcpPromptCancelled', message: 'cancelled by user', code: 'CANCELLED' },
      })),
    }));
    const { requestId } = await procedures.promptDetached(prompt);
    await expect(procedures.waitPromptDetached({ requestId })).rejects.toMatchObject({
      code: 'CANCELLED', message: expect.stringContaining('cancelled by user'),
    });
  });

  it('keeps the runtime\'s credits finding on a later wait RPC, with the words as they were', async () => {
    const { dispatch, procedures } = promptFixture();
    dispatch.mockReturnValue(ok({
      admission: Promise.resolve(ok({ queued: false })),
      completion: Promise.resolve(fail('prompt_failed', {
        cause: { name: 'ForegroundError', message: 'the failing side said this', code: 'credits_exhausted' },
      })),
    }));
    const { requestId } = await procedures.promptDetached(prompt);
    await expect(procedures.waitPromptDetached({ requestId })).rejects.toMatchObject({
      cause: { code: 'credits_exhausted' }, message: 'the failing side said this',
    });
  });
});
