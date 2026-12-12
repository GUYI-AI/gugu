import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { sessionWindowVisibility, windowPauser, WindowPauser } from './session-window-pause';

function fixture() {
  const connection = Object.assign(new EventEmitter(), { send: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined) });
  const warn = vi.fn();
  const paused = vi.fn();
  const pauser = windowPauser(connection, { warn });
  pauser.register({ targetId: 'owner', windowPaused: paused });
  const attach = (openerId?: string, sessionId: unknown = 'held') => connection.emit('event', {
    method: 'Target.attachedToTarget',
    params: { waitingForDebugger: true, sessionId, targetInfo: { type: 'page', targetId: 'popup', openerId } },
  });
  return { connection, pauser, paused, attach };
}

describe('window holds use the owner target identity', () => {
  it('holds page targets only and dispatches an owned popup by id', () => {
    const f = fixture();
    expect(f.connection.send).toHaveBeenCalledExactlyOnceWith('Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'page', exclude: false }, { exclude: true }],
    });
    f.attach('owner');
    expect(f.paused).toHaveBeenCalledExactlyOnceWith('popup', 'held', { url: 'about:blank', opener: true });
  });

  it('resumes and detaches unrelated valid page targets', async () => {
    const f = fixture();
    f.attach();
    await vi.waitFor(() => expect(f.connection.send).toHaveBeenCalledWith(
      'Target.detachFromTarget', { sessionId: 'held' }, undefined, expect.objectContaining({ timeoutMs: 2_000 }),
    ));
    expect(f.connection.send).toHaveBeenCalledWith('Runtime.runIfWaitingForDebugger', {}, 'held', expect.any(Object));
    expect(f.paused).not.toHaveBeenCalled();
  });

  it('settles a held session at its two-second deadline without a CDP reply', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.connection.send.mockImplementation((method) => {
        if (method === 'Target.getTargetInfo') return Promise.reject(new Error('No target with given id found'));
        return new Promise(() => {});
      });
      f.attach('owner');
      const keep = f.pauser.keep('popup', true);
      const duplicate = f.pauser.close('popup');
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(keep).resolves.toBe('timed-out');
      await duplicate;
      await f.pauser.keep('popup', true);
      const methods = f.connection.send.mock.calls.map(call => call[0]);
      expect(methods.filter(method => method === 'Runtime.runIfWaitingForDebugger')).toHaveLength(1);
      expect(methods).not.toContain('Target.closeTarget');
    } finally { vi.useRealTimers(); }
  });

  it('discards a hold on target destruction without resuming its former session', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.attach('owner');
      f.connection.emit('event', { method: 'Target.targetDestroyed', params: { targetId: 'popup' } });
      await f.pauser.close('popup');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(f.connection.send).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('coalesces concurrent registration and retries a rejected enable', async () => {
    const f = fixture();
    f.connection.send.mockClear();
    const pauser = new WindowPauser(f.connection, { warn: vi.fn() });
    f.connection.send.mockRejectedValueOnce(new Error('temporary attach failure'));
    const owner = { targetId: 'one', windowPaused: vi.fn() };
    const another = { targetId: 'two', windowPaused: vi.fn() };
    await Promise.allSettled([pauser.register(owner), pauser.register(another)]);
    expect(f.connection.send).toHaveBeenCalledTimes(1);
    await expect(pauser.register(another)).resolves.toBeUndefined();
    expect(f.connection.send).toHaveBeenCalledTimes(2);
  });

  it('queries, retries and confirms shutdown of a denied target whose close did not answer', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.attach('owner');
      const closeReply = new Promise<never>(() => {});
      f.connection.send.mockImplementationOnce(() => closeReply)
        .mockResolvedValueOnce({ targetInfo: { targetId: 'popup' } })
        .mockResolvedValueOnce({ success: true })
        .mockRejectedValueOnce(new Error('No target with given id found'));
      const closing = f.pauser.close('popup').catch(error => error);
      await vi.advanceTimersByTimeAsync(2_100);
      await expect(closing).resolves.toBeUndefined();
      expect(f.connection.send.mock.calls.slice(1).map(call => call[0])).toEqual([
        'Target.closeTarget', 'Target.getTargetInfo', 'Target.closeTarget', 'Target.getTargetInfo',
      ]);
    } finally { vi.useRealTimers(); }
  });

  it('does not command a malformed debugger session', () => {
    const f = fixture();
    f.attach('owner', 42);
    expect(f.connection.send).toHaveBeenCalledTimes(1);
    expect(f.paused).not.toHaveBeenCalled();
  });

  it('serializes picture pause and recovery and drops duplicate visibility changes', async () => {
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    const set = vi.fn((value: boolean) => value ? paused : Promise.resolve());
    const setOccluded = sessionWindowVisibility(set);
    const hide = setOccluded(true);
    const duplicate = setOccluded(true);
    const show = setOccluded(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(set.mock.calls).toEqual([[true]]);
    release();
    await Promise.all([hide, duplicate, show]);
    expect(set.mock.calls).toEqual([[true], [false]]);
  });
});
