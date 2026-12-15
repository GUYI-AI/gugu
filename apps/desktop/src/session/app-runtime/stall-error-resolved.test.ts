import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPage, untilAdvancing } from './fake-file-service';

/**
 * A stall (the file service went silent) is said on the tab as an error; once the file has synced again that very
 * error is taken back (`reportError` level `resolved`), so the tab is not left red over a file that is online.
 */

type TextFile = { text: string; insert(index: number, text: string): void; readonly status: string; close(): void };

afterEach(() => {
  vi.useRealTimers();
});

describe('a stall’s error, once the file is back', () => {
  it('synced again: the stall’s own error is taken back, word for word', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { service, open, host, STALL_MS } = await loadPage<TextFile>('text');
    const file = await open();
    const calls = host.reportError.mock.calls as unknown as [string, { level?: string }?][];
    service.silent = true;
    file.insert(0, 'kept');
    await untilAdvancing(() => calls.some(([message]) => message.includes('did not answer')), STALL_MS * 3);
    const stall = calls.find(([message]) => message.includes('did not answer'))![0];
    expect(file.status).toBe('offline');
    expect(calls.filter(([, options]) => options?.level === 'resolved')).toEqual([]);

    service.silent = false;
    await untilAdvancing(() => file.status === 'online', STALL_MS * 12);
    expect(calls.filter(([, options]) => options?.level === 'resolved')).toEqual([[stall, { level: 'resolved' }]]);
    expect(service.text('item-1@1')).toBe('kept');
    file.close();
  });
});
