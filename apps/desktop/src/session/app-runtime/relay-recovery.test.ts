// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { SocketEvents } from '@shared/extensions/file-sync-core';
import { loadPage } from './fake-file-service';
import type { SyncPortLike } from './sync-link';

type File = { insert(index: number, text: string): void; saved: boolean; status: string; close(): void };

it.each(['snapshot', 'socket'])('syncs an open file after one failed reconnect (%s)', async (failure) => {
  const { service, open } = await loadPage<File>();
  const { FileSyncRelay } = await import('@shared/extensions/file-sync-core');
  const { setSyncPortSource } = await import('./sync-link');
  let socket!: SocketEvents;
  let attempts = 0;
  const relay = new FileSyncRelay({
    serviceUrl: () => 'ws://fixture.invalid',
    token: async () => {
      if (++attempts === 2 && failure === 'snapshot') throw new Error('temporary read failure');
      return 'fixture';
    },
    connect(_url, _protocols, channel) {
      if (attempts === 2 && failure === 'socket') throw new Error('temporary connection failure');
      socket = channel;
      service.toPage = ({ data }) => {
        if (data instanceof ArrayBuffer) channel.message(new Uint8Array(data));
      };
      setTimeout(() => channel.open(), 0);
      return {
        send: (frame) => service.fromPage(frame.slice().buffer),
        close: (code, reason) => channel.close(code, reason),
        ping: () => false,
        terminate: () => {},
      };
    },
    hasCapability: () => true,
    warn: vi.fn(),
  });
  const port: SyncPortLike = { onmessage: null, postMessage: (message) => relay.fromPage(page, message) };
  const page = relay.attachPage(1, 'note', {
    post: (data) => { setTimeout(() => port.onmessage?.({ data }), 0); },
    close: () => {},
  });
  relay.grant(page, { docName: 'item-1@1', itemId: 'item-1', access: 'rw', needs: null });
  setSyncPortSource(async () => port);

  vi.useFakeTimers();
  let file: File | undefined;
  try {
    const opened = open();
    // Finish the initial sync, including the peer's reply, before the connection goes away.
    await vi.advanceTimersByTimeAsync(500);
    file = await opened;
    expect(file.status).toBe('online');
    service.keys.clear();
    socket.close(1006, 'disconnected');
    await vi.advanceTimersByTimeAsync(100);
    expect(file.status).toBe('offline');
    file.insert(0, 'note');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(file.status).toBe('online');
    expect(attempts).toBe(3);
    expect(file.saved).toBe(true);
    expect(service.text('item-1@1')).toBe('note');
  } finally {
    file?.close();
    relay.pageGone(page.id);
    vi.useRealTimers();
  }
});
