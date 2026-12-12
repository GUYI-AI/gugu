import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { sessionWindowVisibility, windowPauser } from './session-window-pause';

function fixture() {
  const connection = Object.assign(new EventEmitter(), { send: vi.fn(async (..._args: unknown[]) => undefined) });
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
    f.attach('other');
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
      f.connection.send.mockImplementation(() => new Promise(() => {}));
      f.attach('owner');
      const keep = f.pauser.keep('popup', true).catch(error => error);
      const duplicate = f.pauser.close('popup');
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(keep).resolves.toMatchObject({ message: expect.stringContaining('two seconds') });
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
