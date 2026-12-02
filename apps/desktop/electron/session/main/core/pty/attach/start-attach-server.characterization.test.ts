import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_UPDATE_CONTROL_RPCS } from '@gugu/core/cloud/serverMachineHealth';
import { startPtyAttachServer } from './attach-server';
import { HOST_RESUME_CALL } from './attach-protocol';
import { startSessionPtyAttachServer } from './start-attach-server';

vi.mock('./attach-server', () => ({ startPtyAttachServer: vi.fn() }));
vi.mock('../server-browser-env', () => ({ installServerBrowserHelpers: vi.fn() }));

const start = vi.mocked(startPtyAttachServer);

function bindCall(options?: Parameters<typeof startSessionPtyAttachServer>[1]) {
  startSessionPtyAttachServer('fixture-data', options);
  expect(start).toHaveBeenCalledExactlyOnceWith('fixture-data', expect.objectContaining({ call: expect.any(Function) }));
  return start.mock.calls[0]![1].call!;
}

beforeEach(() => start.mockClear());

describe('account attach socket control calls', () => {
  it('rejects an invalid suspension start before applying time-zone context or resuming', async () => {
    const resume = vi.fn();
    const timeZone = vi.fn();
    const call = bindCall({ resume, timeZone });
    for (const suspendedSince of ['yesterday', 0, 1.5, Date.now() + 1_000]) {
      expect(await call(HOST_RESUME_CALL, { suspendedSince, timeZoneContext: 'fixture' }))
        .toMatchObject({ error: { code: 'invalid_interval' } });
    }
    expect(timeZone).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it('rejects the resume if the supplied time-zone context cannot be applied', async () => {
    const resume = vi.fn();
    const payload = { timeZoneContext: 'fixture' };
    expect(await bindCall({ resume })(HOST_RESUME_CALL, payload))
      .toMatchObject({ error: { code: 'unsupported_context' } });
    start.mockClear();
    const timeZone = () => { throw new Error('Unknown zone'); };
    expect(await bindCall({ resume, timeZone })(HOST_RESUME_CALL, payload))
      .toEqual({ error: { code: 'invalid_context', message: 'Unknown zone' } });
    expect(resume).not.toHaveBeenCalled();
  });

  it('applies context before resuming and preserves the suspension start and account PID', async () => {
    const steps: string[] = [];
    const resume = vi.fn(() => { steps.push('resume'); });
    const timeZone = vi.fn(() => { steps.push('context'); });
    const call = bindCall({ resume, timeZone });
    const suspendedSince = Date.now() - 1_000;
    const timeZoneContext = { zone: 'UTC' };
    expect(await call(HOST_RESUME_CALL, { suspendedSince, timeZoneContext }))
      .toEqual({ result: { resumed: true, pid: process.pid } });
    expect(timeZone).toHaveBeenCalledExactlyOnceWith(timeZoneContext);
    expect(resume).toHaveBeenCalledExactlyOnceWith(suspendedSince);
    expect(steps).toEqual(['context', 'resume']);
  });

  it('passes update control through and rejects a call without a dispatch entry', async () => {
    const reply = { result: 'updated' };
    const serverUpdate = vi.fn(() => reply);
    const call = bindCall({ serverUpdate });
    const payload = { version: '1.2.3' };
    const update = [...SERVER_UPDATE_CONTROL_RPCS][0]!;
    expect(await call(update, payload)).toBe(reply);
    expect(serverUpdate).toHaveBeenCalledExactlyOnceWith(update, payload);
    expect(await call('fixture.unsupported', null)).toMatchObject({ error: { code: 'unsupported_call' } });
  });
});
