import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPage, untilAdvancing } from './fake-file-service';

/**
 * A stall (the file service went silent) passes on its own: the file goes offline, connects again and is online once
 * it syncs. It is a hint in the App's record, never an error — an error would leave the tab red after the file is back.
 */

type TextFile = { text: string; insert(index: number, text: string): void; readonly status: string; close(): void };

afterEach(() => {
  vi.useRealTimers();
});

describe('a stall', () => {
  it('is said as a hint (no red tab), goes offline, and is online again once the service answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { service, open, host, STALL_MS } = await loadPage<TextFile>('text');
    const file = await open();
    const calls = host.reportError.mock.calls as unknown as [string, { level?: string }?][];
    service.silent = true;
    file.insert(0, 'kept');
    await untilAdvancing(() => calls.some(([message]) => message.includes('did not answer')), STALL_MS * 3);
    expect(file.status).toBe('offline');
    expect(calls.filter(([message]) => message.includes('did not answer')).map(([, options]) => options?.level)).toEqual(['hint']);

    service.silent = false;
    await untilAdvancing(() => file.status === 'online', STALL_MS * 12);
    expect(service.text('item-1@1')).toBe('kept');
    file.close();
  });
});
