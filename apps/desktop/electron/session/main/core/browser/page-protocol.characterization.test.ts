import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createPageProtocol } from './page-protocol';

function taskPage() {
  let attached = false;
  const debuggerApi = Object.assign(new EventEmitter(), {
    attach: vi.fn((_version: string) => { attached = true; }),
    detach: vi.fn(() => { attached = false; }),
    isAttached: () => attached,
    sendCommand: vi.fn<(method: string, params: Record<string, unknown>, sessionId?: string) => Promise<unknown>>(async () => ({})),
  });
  const contents = Object.assign(new EventEmitter(), {
    debugger: debuggerApi,
    getURL: () => 'https://example.test/task',
    isDestroyed: () => false,
    isLoading: () => false,
    navigationHistory: { getAllEntries: () => [], getActiveIndex: () => -1 },
  });
  return { contents: contents as unknown as WebContents, debuggerApi };
}

describe('borrowed page protocol lifetime', () => {
  it('attaches once for concurrent commands and releases the debugger at owner cancellation', async () => {
    const { contents, debuggerApi } = taskPage();
    const owner = new AbortController();
    const lease = createPageProtocol(contents, { signal: owner.signal });
    const closed = vi.fn();
    lease.onClose(closed);

    await Promise.all([lease.send('Page.enable'), lease.send('Runtime.enable')]);
    expect(debuggerApi.attach).toHaveBeenCalledExactlyOnceWith('1.3');
    expect(lease.attached).toBe(true);

    owner.abort();
    expect(closed).toHaveBeenCalledExactlyOnceWith('the browser connection was cancelled');
    expect(debuggerApi.detach).toHaveBeenCalledTimes(1);
    expect(debuggerApi.listenerCount('message')).toBe(0);
    expect(lease.attached).toBe(false);
    await expect(lease.send('Page.enable')).rejects.toThrow('the browser connection was cancelled');
    expect(debuggerApi.sendCommand).toHaveBeenCalledTimes(2);
  });

  it('observes a cancelled native command without replaying it or ending the lease', async () => {
    const { contents, debuggerApi } = taskPage();
    const sent = vi.fn();
    const lease = createPageProtocol(contents, { sent });
    const controller = new AbortController();
    let rejectNative: (error: Error) => void = () => {};
    const native = new Promise((_resolve, reject) => { rejectNative = reject; });
    debuggerApi.sendCommand.mockReturnValueOnce(native);
    const cancellation = new Error('single command cancelled');

    const command = lease.send('Page.enable', {}, undefined, controller.signal);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledExactlyOnceWith('Page.enable', {}, undefined, native, controller.signal));
    controller.abort(cancellation);
    await expect(command).rejects.toBe(cancellation);
    rejectNative(new Error('native result arrived after cancellation'));
    expect(lease.attached).toBe(true);

    await expect(lease.send('Runtime.enable')).resolves.toEqual({});
    expect(debuggerApi.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Page.enable', 'Runtime.enable']);
    lease.close();
  });
});
